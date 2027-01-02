import multer from 'multer';

// رفع مرفقات الجسر عن طريق السيرفر: الملف بيتحجز في الذاكرة (مش على الديسك) لأن
// الـfunction على Vercel مش مكان تتخزن فيه ملفات مؤقتة، وبعد كده بنبعته R2 على طول.
// السقف 4 ميجا: Vercel بيرفض أي طلب أكبر من 4.5 ميجا قبل ما يوصلنا أصلاً، فالأحسن
// نرفضه إحنا برسالة عربي واضحة بدل خطأ منصة مش مفهوم.
const MAX_SERVER_UPLOAD_BYTES = 4 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SERVER_UPLOAD_BYTES, files: 1 }
});

// بنلفّ الـmiddleware بتاع multer عشان أخطاء الحجم والنوع ترجع JSON عربي،
// بدل ما Express يرجّع صفحة HTML أو 500 مبهمة.
const bridgeUploadSingle = (req, res, next) => {
  upload.single('file')(req, res, (error) => {
    if (!error) return next();

    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        message: `الملف أكبر من الحد المسموح للرفع المباشر (${Math.round(MAX_SERVER_UPLOAD_BYTES / (1024 * 1024))} ميجا).`
      });
    }

    return res.status(400).json({ message: `فشل قراءة الملف المرفوع: ${error.message}` });
  });
};

export { MAX_SERVER_UPLOAD_BYTES };
export default bridgeUploadSingle;
