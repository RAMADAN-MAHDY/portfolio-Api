import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutBucketCorsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import dotenv from 'dotenv';

dotenv.config();

const R2_ACCESS_KEY = process.env.R2_ACCESS_KEY;
const R2_SECRET_KEY = process.env.R2_SECRET_KEY;
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME;
const R2_ENDPOINT = process.env.R2_ENDPOINT;

if (!R2_ACCESS_KEY || !R2_SECRET_KEY || !R2_BUCKET_NAME || !R2_ENDPOINT) {
  console.error('R2 environment variables are not fully configured.');
  process.exit(1);
}

const s3Client = new S3Client({
  region: 'auto',
  endpoint: R2_ENDPOINT,
  credentials: {
    accessKeyId: R2_ACCESS_KEY,
    secretAccessKey: R2_SECRET_KEY,
  },
});

// باكِت البريدج ليه مفاتيحه الخاصة: ده باكِت تاني على نفس الأكونت، ومفتاحه
// مقصور عليه، فلو استخدمنا مفاتيح المشروع عليه الطلبات هتترفض. لو المتغيرات
// مش مسجّلة بنرجع لعميل المشروع زي الأول، فالسلوك القديم ما بيتغيرش.
const R2_BRIDGE_BUCKET_NAME = process.env.R2_BRIDGE_BUCKET || '';
const R2_BRIDGE_ACCESS_KEY = process.env.R2_BRIDGE_ACCESS_KEY;
const R2_BRIDGE_SECRET_KEY = process.env.R2_BRIDGE_SECRET_KEY;

const bridgeClientConfigured = Boolean(R2_BRIDGE_ACCESS_KEY && R2_BRIDGE_SECRET_KEY);

const bridgeS3Client = bridgeClientConfigured
  ? new S3Client({
      region: 'auto',
      endpoint: process.env.R2_BRIDGE_ENDPOINT || R2_ENDPOINT,
      credentials: {
        accessKeyId: R2_BRIDGE_ACCESS_KEY,
        secretAccessKey: R2_BRIDGE_SECRET_KEY,
      },
    })
  : s3Client;

// كل دالة بتاخد باكِت: بنختار العميل حسب الباكِت، مش حسب نوع العملية.
const clientForBucket = (bucket) => (
  R2_BRIDGE_BUCKET_NAME && bucket === R2_BRIDGE_BUCKET_NAME ? bridgeS3Client : s3Client
);

// bucketName اختياري زي getPreSignedUrlForUpload: مرفقات الجسر ليها باكِت
// (أو بادئة) مختلفة، وباقي الاستخدامات القديمة بتفضل على R2_BUCKET_NAME.
const uploadFile = async (fileBuffer, fileName, contentType, folder = '', bucketName = R2_BUCKET_NAME) => {
  const key = folder ? `${folder}/${fileName}` : fileName;
  const uploadParams = {
    Bucket: bucketName,
    Key: key,
    Body: fileBuffer,
    ContentType: contentType,
  };

  try {
    await clientForBucket(bucketName).send(new PutObjectCommand(uploadParams));
    return key;
  } catch (error) {
    console.error('Error uploading file to R2:', error);
    throw new Error('فشل رفع الملف إلى خدمة التخزين السحابي.');
  }
};

// bucketName اختياري: مرفقات الجسر بتروح باكِت منفصل عن باكِت الكتب،
// وباقي الاستخدامات القديمة بتفضل على R2_BUCKET_NAME زي ما هي.
const getPreSignedUrlForUpload = async (fileName, contentType, folder = '', bucketName = R2_BUCKET_NAME) => {
  const key = folder ? `${folder}/${fileName}` : fileName;
  const uploadParams = {
    Bucket: bucketName,
    Key: key,
    ContentType: contentType,
  };

  try {
    const command = new PutObjectCommand(uploadParams);
    const signedUrl = await getSignedUrl(clientForBucket(bucketName), command, { expiresIn: 3600 });
    return { signedUrl, key };
  } catch (error) {
    console.error('Error generating pre-signed URL:', error);
    throw new Error('فشل إنشاء رابط للتخزين السحابي.');
  }
};

const getFileStream = async (key) => {
  const getParams = {
    Bucket: R2_BUCKET_NAME,
    Key: key,
  };

  try {
    const response = await s3Client.send(new GetObjectCommand(getParams));
    return response.Body;
  } catch (error) {
    console.error('Error getting file stream from R2:', error);
    throw new Error('فشل الحصول على الملف من خدمة التخزين السحابي.');
  }
};

// رابط تنزيل موقّع: الباكِت مش عام، فالملف بيتقرا برابط مؤقت بس،
// وبنقدر نحدد اسم التنزيل اللي هيظهر للمستخدم عن طريق Content-Disposition.
const getPreSignedUrlForDownload = async (key, { bucket = R2_BUCKET_NAME, expiresIn = 3600, downloadName = '' } = {}) => {
  const params = {
    Bucket: bucket,
    Key: key,
  };

  if (downloadName) {
    // اسم الملف ممكن يكون فيه عربي، فبنعمله ترميز قبل ما يتحط في الهيدر.
    params.ResponseContentDisposition = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }

  try {
    const command = new GetObjectCommand(params);
    const signedUrl = await getSignedUrl(clientForBucket(bucket), command, { expiresIn });
    return signedUrl;
  } catch (error) {
    console.error('Error generating download pre-signed URL:', error);
    throw new Error('فشل إنشاء رابط تنزيل للملف.');
  }
};

// بنتأكد إن المفتاح موجود فعلاً وإن حجمه ونوعه زي ما العميل قال،
// بدل ما نثق في بيانات جاية من برّه. بيرجّع null لو الملف مش موجود.
const headFile = async (key, bucket = R2_BUCKET_NAME) => {
  try {
    const response = await clientForBucket(bucket).send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      size: Number(response.ContentLength) || 0,
      contentType: response.ContentType || '',
    };
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound') return null;
    throw error;
  }
};

// قاعدة CORS على الباكِت: الرفع بيتم من المتصفح مباشرة على R2، فمن غير القاعدة
// دي المتصفح بيرفض الطلب قبل ما يتبعت أصلاً. بنسمح بالـPUT/GET/HEAD من
// دومينات الموقع بس (مش *).
const setBucketCors = async (origins, bucket = R2_BUCKET_NAME) => {
  const command = new PutBucketCorsCommand({
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: origins,
          AllowedMethods: ['PUT', 'GET', 'HEAD'],
          AllowedHeaders: ['*'],
          ExposeHeaders: ['ETag'],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  });

  await clientForBucket(bucket).send(command);
};

const deleteFile = async (fileName) => {
  const deleteParams = {
    Bucket: R2_BUCKET_NAME,
    Key: fileName,
  };

  try {
    await s3Client.send(new DeleteObjectCommand(deleteParams));
    return { success: true, message: 'تم حذف الملف بنجاح من R2.' };
  } catch (error) {
    console.error('Error deleting file from R2:', error);
    throw new Error('فشل حذف الملف من خدمة التخزين السحابي.');
  }
};

export {
  uploadFile,
  R2_BRIDGE_BUCKET_NAME,
  deleteFile,
  getPreSignedUrlForUpload,
  getPreSignedUrlForDownload,
  getFileStream,
  headFile,
  setBucketCors,
  R2_BUCKET_NAME,
};
