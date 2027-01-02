import mongoose from 'mongoose';
import crypto from 'node:crypto';
import BridgeMessage from '../schema/BridgeMessage.js';
import { notifyBridge, authorizeBridgeChannel, BRIDGE_CHANNEL } from '../pusher/bridgePusher.js';
import {
  uploadFile,
  getPreSignedUrlForUpload,
  getPreSignedUrlForDownload,
  headFile,
  setBucketCors,
  R2_BUCKET_NAME
} from '../services/r2Service.js';

// حدود النص متكررة في الـschema كمان، لكن هنا بنرفض الطلب قبل ما نوصل للداتابيز
// عشان الرد يبقى رسالة عربية واضحة بدل خطأ Validation من Mongoose.
const MAX_TEXT_LENGTH = 20000;
const MAX_PAGE_SIZE = 50;
const DEFAULT_PAGE_SIZE = 20;
// الـinbox بيرجّع افتراضيًا آخر 50 رسالة (أقصى حد مسموح)، عشان الأداة تشوف كل حاجة.
const INBOX_DEFAULT_LIMIT = 50;

// الحقول المسموحة في كل نوع طلب. أي حقل زيادة بيترفض بدل ما يتجاهل بصمت،
// عشان لو حد كتب اسم حقل غلط (txt بدل text مثلاً) ياخد خطأ فوراً مش رسالة فاضية.
const ALLOWED_FIELDS = {
  ask: ['text', 'replyTo', 'source', 'attachments'],
  reply: ['text', 'source', 'attachments'],
  send: ['text', 'replyTo', 'source', 'attachments']
};

// مصدر الرسالة من ناحية الوكيل. القيمة الافتراضية instinct عشان الرسايل القديمة
// والعميل اللي مش بيبعت الحقل يفضلوا زي ما هم.
const ALLOWED_SOURCES = ['instinct', 'copilot'];

const validateSource = (value) => {
  if (value === undefined || value === null || value === '') return null;
  if (!ALLOWED_SOURCES.includes(value)) {
    return 'source لازم تكون instinct أو copilot.';
  }
  return null;
};

// بيرجّع أول حقل غير مسموح، أو null لو كل الحقول معروفة.
const findUnknownField = (body, allowed) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '__body__';
  const keys = Object.keys(body);
  return keys.find((key) => !allowed.includes(key)) || null;
};

// تحقق مشترك من النص: لازم يكون string، وبعد الـtrim مش فاضي، ومش أطول من الحد.
const validateText = (value) => {
  if (typeof value !== 'string') return 'النص لازم يكون string.';
  const trimmed = value.trim();
  if (!trimmed) return 'النص مطلوب ومش ممكن يكون فاضي.';
  if (trimmed.length > MAX_TEXT_LENGTH) {
    return `النص أطول من الحد المسموح (${MAX_TEXT_LENGTH} حرف).`;
  }
  return null;
};

// replyTo لو اتبعت لازم يكون ObjectId صالح، وإلا Mongoose هيرفضه برسالة إنجليزي.
const validateReplyTo = (value) => {
  if (value === undefined || value === null || value === '') return null;
  if (!mongoose.Types.ObjectId.isValid(value)) return 'replyTo لازم يكون id صالح.';
  return null;
};

// ---------------------------------------------------------------------------
// المرفقات — صور/فيديو/ملفات على R2، والرفع من المتصفح أو من الأداة مباشرة
// برابط موقّع، عشان سقف 4.5 ميجا بتاع Vercel ما يبقاش عقبة. السيرفر بيوقّع بس
// وبيتحقق من المفاتيح؛ البايتات عمرها ما بتعدّي على الـfunction.
// ---------------------------------------------------------------------------

// باكِت منفصل للمرفقات. لو المتغير مش مسجّل على السيرفر بنستخدم باكِت المشروع
// مع بادئة switch/ عشان المرفقات ما تتلخبطش مع ملفات الكتب.
const BRIDGE_BUCKET = process.env.R2_BRIDGE_BUCKET || R2_BUCKET_NAME;
const BRIDGE_KEY_PREFIX = process.env.R2_BRIDGE_BUCKET ? '' : 'switch/';
const MAX_ATTACHMENTS_PER_MESSAGE = 5;
// سقف المرفق الواحد. الرفع المباشر برابط موقّع ما بيعدّيش على الـfunction،
// فالسقف هنا حماية من ملفات ضخمة بالغلط مش حد تقني في Vercel.
const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;
const PRESIGN_EXPIRES_SECONDS = 3600;
// سقف الرفع عن طريق السيرفر أقل بكتير من سقف المرفق نفسه: Vercel بيرفض أي طلب
// أكبر من 4.5 ميجا قبل ما يوصل للـfunction أصلاً، فبنرفض إحنا عند 4 ميجا برسالة
// عربي واضحة بدل ما الطلب يفشل برّه بخطأ إنجليزي مش مفهوم.
const SERVER_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

// الأنواع المسموحة مقسومة على المجلدات: النوع هو اللي بيحدد المجلد،
// فالعميل ما يقدرش يحط صورة في مجلد الملفات أو العكس.
const ATTACHMENT_TYPES = {
  images: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'],
  videos: ['video/mp4', 'video/webm', 'video/quicktime'],
  files: [
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
    'application/zip',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
};

const ALL_ATTACHMENT_TYPES = new Set(Object.values(ATTACHMENT_TYPES).flat());

// المفاتيح اللي السيرفر بيعملها بس هي اللي بتتقبل: لازم تبدأ ببادئة الجسر
// وبعدها مجلد معروف واسم آمن. أي مفتاح تاني (زي مفاتيح الكتب) بيترفض.
const BRIDGE_KEY_PATTERN = new RegExp(
  `^${BRIDGE_KEY_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(images|files|videos)/[A-Za-z0-9][A-Za-z0-9._-]{0,179}$`
);

// بيرجّع اسم المجلد حسب النوع، أو null لو النوع مش مسموح.
const folderForType = (type) => {
  const normalized = String(type || '').trim().toLowerCase();
  return Object.keys(ATTACHMENT_TYPES).find((folder) => ATTACHMENT_TYPES[folder].includes(normalized)) || null;
};

// اسم الملف اللي بيتحط في المفتاح: بنشيل أي مسار وأي حرف غريب عشان المفتاح
// يفضل بسيط وآمن في R2 وفي الـURL.
const sanitizeFileName = (name) => {
  const base = String(name || '').split(/[/\\]/).pop() || 'file';
  const cleaned = base
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return cleaned || 'file';
};

const validateAttachmentMeta = (body) => {
  const unknown = findUnknownField(body, ['name', 'size', 'type']);
  if (unknown) return `حقل غير معروف: ${unknown}`;

  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name) return 'اسم الملف مطلوب.';
  if (name.length > 200) return 'اسم الملف أطول من الحد المسموح (200 حرف).';

  const size = Number(body?.size);
  if (!Number.isFinite(size) || size <= 0) return 'حجم الملف لازم يكون رقم أكبر من صفر.';
  if (size > MAX_ATTACHMENT_BYTES) {
    return `حجم الملف أكبر من الحد المسموح (${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} ميجا).`;
  }

  const type = String(body?.type || '').trim().toLowerCase();
  if (!ALL_ATTACHMENT_TYPES.has(type)) return `نوع الملف غير مسموح: ${type || 'فاضي'}.`;

  return null;
};

// تحقق من مصفوفة المرفقات اللي جاية مع الرسالة: الشكل والحجم والنوع والمفتاح.
const validateAttachments = (value) => {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return 'attachments لازم تكون مصفوفة.';
  if (value.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return `أقصى عدد مرفقات في الرسالة الواحدة ${MAX_ATTACHMENTS_PER_MESSAGE}.`;
  }

  for (const item of value) {
    const unknown = findUnknownField(item, ['key', 'name', 'size', 'type']);
    if (unknown) return `حقل غير معروف في المرفق: ${unknown}`;

    const key = typeof item?.key === 'string' ? item.key.trim() : '';
    if (!BRIDGE_KEY_PATTERN.test(key)) return 'مفتاح المرفق مش تابع للجسر أو شكله غير صالح.';

    const metaError = validateAttachmentMeta({
      name: item?.name,
      size: item?.size,
      type: item?.type
    });
    if (metaError) return metaError;
  }

  return null;
};

// بعد التحقق الشكلي بنتأكد من R2 نفسه: الملف موجود؟ وحجمه ونوعه زي ما العميل قال؟
// كده مفيش مرفق وهمي ولا حجم مكبّر مكتوب في الداتابيز بس.
const resolveAttachments = async (value) => {
  const list = Array.isArray(value) ? value : [];
  if (!list.length) return [];

  const resolved = [];
  for (const item of list) {
    const key = String(item.key).trim();
    const meta = await headFile(key, BRIDGE_BUCKET);
    if (!meta) {
      const error = new Error(`المرفق مش موجود على التخزين: ${key}`);
      error.statusCode = 400;
      throw error;
    }

    const declaredSize = Number(item.size);
    if (meta.size && Math.abs(meta.size - declaredSize) > 1) {
      const error = new Error(`حجم المرفق على التخزين (${meta.size}) مش مطابق للحجم المُعلن (${declaredSize}).`);
      error.statusCode = 400;
      throw error;
    }

    const storedType = String(meta.contentType || '').toLowerCase();
    if (storedType && storedType !== String(item.type).toLowerCase()) {
      const error = new Error('نوع المرفق على التخزين مش مطابق للنوع المُعلن.');
      error.statusCode = 400;
      throw error;
    }

    resolved.push({
      key,
      name: String(item.name).trim(),
      size: meta.size || declaredSize,
      type: storedType || String(item.type).trim().toLowerCase()
    });
  }

  return resolved;
};

// منطق التوقيع المشترك بين مسار الأداة (bridgeAuth) ومسار الصفحة (adminAuth).
const presignUpload = async (req, res) => {
  try {
    const metaError = validateAttachmentMeta(req.body);
    if (metaError) return res.status(400).json({ message: metaError });

    const name = String(req.body.name).trim();
    const type = String(req.body.type).trim().toLowerCase();
    const folder = folderForType(type);
    const key = `${BRIDGE_KEY_PREFIX}${folder}/${crypto.randomUUID()}-${sanitizeFileName(name)}`;

    const { signedUrl } = await getPreSignedUrlForUpload(key, type, '', BRIDGE_BUCKET);

    res.status(200).json({
      message: 'تم تجهيز رابط الرفع.',
      key,
      uploadUrl: signedUrl,
      expiresIn: PRESIGN_EXPIRES_SECONDS
    });
  } catch (error) {
    console.error('Error creating bridge upload URL:', error);
    res.status(500).json({ message: 'فشل تجهيز رابط الرفع.' });
  }
};

// رابط تنزيل موقّع لمفتاح واحد. نفس التحقق من البادئة قبل التوقيع.
const presignDownload = async (req, res) => {
  try {
    const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    if (!BRIDGE_KEY_PATTERN.test(key)) {
      return res.status(400).json({ message: 'مفتاح المرفق مش تابع للجسر أو شكله غير صالح.' });
    }

    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    const url = await getPreSignedUrlForDownload(key, {
      bucket: BRIDGE_BUCKET,
      expiresIn: PRESIGN_EXPIRES_SECONDS,
      downloadName: name || key.split('/').pop()
    });

    res.status(200).json({ message: 'تم تجهيز رابط التنزيل.', url, expiresIn: PRESIGN_EXPIRES_SECONDS });
  } catch (error) {
    console.error('Error creating bridge download URL:', error);
    res.status(500).json({ message: 'فشل تجهيز رابط التنزيل.' });
  }
};

// POST /bridge/attachments/presign — الأداة بتطلب رابط رفع قبل ما ترفع الملف.
export const presignAttachment = presignUpload;

// POST /bridge/attachments/admin-presign — نفس الحاجة لصفحة الأدمن.
export const presignAttachmentAdmin = presignUpload;

// GET /bridge/attachments/url?key=&name= — رابط تنزيل للأداة.
export const getAttachmentUrl = presignDownload;

// GET /bridge/attachments/admin-url?key=&name= — رابط تنزيل للصفحة.
export const getAttachmentUrlAdmin = presignDownload;

// POST /bridge/attachments/setup-cors — مرة واحدة بعد النشر: بيحط قاعدة CORS
// على باكِت المرفقات عشان المتصفح يقدر يرفع عليه مباشرة. مسار إداري محمي،
// وتشغيله أكتر من مرة آمن لأنه بيستبدل نفس القاعدة.
export const setupAttachmentCors = async (req, res) => {
  try {
    const origins = (process.env.BRIDGE_CORS_ORIGINS || 'https://ramadan-three.vercel.app,http://localhost:3000')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    await setBucketCors(origins, BRIDGE_BUCKET);

    res.status(200).json({ message: 'تم ضبط CORS على باكِت المرفقات.', bucket: BRIDGE_BUCKET, origins });
  } catch (error) {
    console.error('Error setting bucket CORS:', error);
    res.status(500).json({ message: `فشل ضبط CORS: ${error?.message || 'خطأ غير معروف'}` });
  }
};

// POST /bridge/attachments/upload — رفع الملف عن طريق السيرفر (multipart).
// بديل الرفع المباشر من المتصفح: ده مش محتاج قاعدة CORS على الباكِت، بس سقفه
// 4 ميجا لأن Vercel بيمنع أي طلب أكبر من 4.5 ميجا.
export const uploadAttachmentAdmin = async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'الملف مطلوب في الحقل file.' });
    }

    const name = String(req.file.originalname || '').trim();
    const type = String(req.file.mimetype || '').trim().toLowerCase();
    const size = Number(req.file.size) || req.file.buffer.length;

    // نفس تحقق المرفق العادي (الاسم/الحجم/النوع) — عشان اللي بيرفع من الصفحة
    // يخضع لنفس القواعد بالظبط، مش نسخة مخففة منها.
    const metaError = validateAttachmentMeta({ name, size, type });
    if (metaError) return res.status(400).json({ message: metaError });

    if (size > SERVER_UPLOAD_MAX_BYTES) {
      return res.status(413).json({
        message: `الملف أكبر من الحد المسموح للرفع المباشر (${Math.round(SERVER_UPLOAD_MAX_BYTES / (1024 * 1024))} ميجا).`
      });
    }

    const folder = `${BRIDGE_KEY_PREFIX}${folderForType(type)}`;
    const key = await uploadFile(
      req.file.buffer,
      `${crypto.randomUUID()}-${sanitizeFileName(name)}`,
      type,
      folder,
      BRIDGE_BUCKET
    );

    res.status(200).json({ message: 'تم رفع الملف.', attachment: { key, name, size, type } });
  } catch (error) {
    console.error('Error uploading bridge attachment:', error);
    res.status(500).json({ message: 'فشل رفع الملف.' });
  }
};

// GET /bridge/messages/:id — رسالة واحدة للأداة، عشان تقدر تنزّل مرفقاتها.
export const getMessageById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'id الرسالة غير صالح.' });
    }

    const bridgeMessage = await BridgeMessage.findById(id).lean();
    if (!bridgeMessage) return res.status(404).json({ message: 'الرسالة غير موجودة.' });

    res.status(200).json({ message: 'تم جلب الرسالة.', bridgeMessage });
  } catch (error) {
    console.error('Error reading bridge message:', error);
    res.status(500).json({ message: 'فشل جلب الرسالة.' });
  }
};

// ---------------------------------------------------------------------------
// مسارات الوكيل (Copilot) — كلها محمية بـbridgeAuth، والتوكن هو اللي بيحدد مين بيكلم.
// ---------------------------------------------------------------------------

// POST /bridge/ask — الوكيل بيبعت سؤال أو رسالة لرمضان.
export const askAgent = async (req, res) => {
  try {
    const unknown = findUnknownField(req.body, ALLOWED_FIELDS.ask);
    if (unknown) {
      return res.status(400).json({ message: `حقل غير معروف: ${unknown}` });
    }

    const { text, replyTo, source } = req.body || {};
    const textError = validateText(text);
    if (textError) return res.status(400).json({ message: textError });

    const replyToError = validateReplyTo(replyTo);
    if (replyToError) return res.status(400).json({ message: replyToError });

    const sourceError = validateSource(source);
    if (sourceError) return res.status(400).json({ message: sourceError });

    const attachmentsError = validateAttachments(req.body.attachments);
    if (attachmentsError) return res.status(400).json({ message: attachmentsError });

    let attachments = [];
    try {
      attachments = await resolveAttachments(req.body.attachments);
    } catch (error) {
      return res.status(error.statusCode || 500).json({ message: error.message || 'فشل التحقق من المرفقات.' });
    }

    // لو الرسالة رد، لازم الأصل يكون موجود فعلاً — وإلا replyTo هيبقى رابط ميت.
    if (replyTo) {
      const original = await BridgeMessage.exists({ _id: replyTo });
      if (!original) return res.status(404).json({ message: 'الرسالة الأصلية غير موجودة.' });
    }

    const bridgeMessage = await BridgeMessage.create({
      role: 'agent',
      source: source || 'instinct',
      text: text.trim(),
      status: 'new',
      replyTo: replyTo || null,
      attachments
    });

    // إشعار لحظي لصفحة الأدمن. بنستنى الـtrigger (await) لأن على Vercel الـfunction
    // بتتجمد بعد الرد، فأي طلب مش مستني بيضيع قبل ما يوصل Pusher.
    await notifyBridge({
      type: 'created',
      role: 'agent',
      source: bridgeMessage.source,
      id: String(bridgeMessage._id),
      // نص الرسالة جوه الحدث نفسه: العميل بيستقبلها لحظي من غير أي طلب زيادة للسيرفر.
      text: bridgeMessage.text,
      createdAt: bridgeMessage.createdAt,
      attachments: bridgeMessage.attachments || []
    });

    res.status(201).json({ message: 'تم حفظ الرسالة.', bridgeMessage });
  } catch (error) {
    console.error('Error saving bridge message from agent:', error);
    res.status(500).json({ message: 'فشل حفظ الرسالة.' });
  }
};

// GET /bridge/inbox?after=<ISO date>&limit= — الرسايل الجديدة اللي جاية من رمضان.
// من غير after بنرجّع اللي لسه status = new، وبنعلّمها seen عشان الوكيل ما يعالجهاش مرتين.
export const getInbox = async (req, res) => {
  try {
    const { after } = req.query;
    // الافتراضي في الـinbox 50 مش 20: الأدوات بتقرا كل ما فاتها، ومش عايزينها ترجع فاضية.
    const limit = Math.min(Number(req.query.limit) || INBOX_DEFAULT_LIMIT, MAX_PAGE_SIZE);
    // مين اللي بيقرا: instinct (الافتراضي، وأي عميل قديم مش بيبعت الحقل) أو copilot.
    const reader = req.query.reader === 'copilot' ? 'copilot' : 'instinct';
    // الافتراضي بقى إن الـinbox يرجّع المحادثة كلها (رسايل رمضان + رسايل الوكلاء)،
    // عشان أي أداة قديمة مش بتبعت البراميتر تشوف ردود Instinct وما تفتكرهاش كلها من المستخدم.
    // لو حد بعت includeAgent=false صريح، بنرجّع رسايل رمضان بس زي السلوك القديم.
    const includeAgent = req.query.includeAgent !== 'false' && req.query.includeAgent !== '0';
    const baseQuery = includeAgent ? {} : { role: 'me' };
    // تعليم المقروء بقى طلب صريح من القارئ، مش حاجة بتحصل لوحدها مع كل قراءة.
    // السبب: أكتر من قارئ (أدوات مختلفة، أو نسخة قديمة وجديدة) بيقروا نفس الـinbox،
    // ولو كل قراءة بتعلّم مقروء، أول قارئ بيخفي الرسايل عن التاني.
    const shouldMarkSeen = req.query.markSeen === 'true' || req.query.markSeen === '1';

    if (req.query.limit !== undefined && Number.isNaN(Number(req.query.limit))) {
      return res.status(400).json({ message: 'limit لازم يكون رقم.' });
    }

    let messages;

    if (after) {
      const afterDate = new Date(after);
      if (Number.isNaN(afterDate.getTime())) {
        return res.status(400).json({ message: 'after لازم يكون تاريخ صالح (ISO).' });
      }

      // بعد نقطة زمنية معيّنة بنرجّع كل حاجة (حتى اللي اتقرت) عشان الوكيل يقدر يعيد بناء السياق.
      messages = await BridgeMessage.find({ ...baseQuery, createdAt: { $gt: afterDate } })
        .sort({ createdAt: 1 })
        .limit(limit)
        .lean();
    } else {
      // من غير after بنرجّع آخر N رسالة من رمضان بأي حالة (new/seen/answered)،
      // مش الـnew بس. غير كده أي قارئ جديد أو أي أداة ضاعت حالتها بتشوف فاضي
      // وتفتكر إن مفيش رسايل، وهي في الحقيقة مليانة.
      const latest = await BridgeMessage.find(baseQuery)
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();

      // بنرجّعهم بالترتيب الزمني الصاعد زي مسار after، فالعميل بياخد نفس الشكل في الحالتين.
      messages = latest.reverse();
    }

    if (shouldMarkSeen) {
      const unreadIds = messages.filter((item) => item.status === 'new').map((item) => item._id);
      if (unreadIds.length) {
        await BridgeMessage.updateMany(
          { _id: { $in: unreadIds } },
          { $set: { status: 'seen' }, $addToSet: { seenBy: reader } }
        );
      }

      // الرسايل اللي اتقرت قبل كده (seen أو answered) بنسجّل القارئ الجديد عليها برضه،
      // عشان تعرف مين شافها مش بس مين أول واحد فتحها.
      const alreadyReadIds = messages.filter((item) => item.status !== 'new').map((item) => item._id);
      if (alreadyReadIds.length) {
        await BridgeMessage.updateMany({ _id: { $in: alreadyReadIds } }, { $addToSet: { seenBy: reader } });
      }
    }

    res.status(200).json({
      message: 'تم جلب الرسايل.',
      count: messages.length,
      markedSeen: shouldMarkSeen,
      messages
    });
  } catch (error) {
    console.error('Error reading bridge inbox:', error);
    res.status(500).json({ message: 'فشل جلب الرسايل.' });
  }
};

// POST /bridge/reply/:id — الوكيل بيرد على رسالة من رمضان.
export const replyToMessage = async (req, res) => {
  try {
    const unknown = findUnknownField(req.body, ALLOWED_FIELDS.reply);
    if (unknown) {
      return res.status(400).json({ message: `حقل غير معروف: ${unknown}` });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'id الرسالة غير صالح.' });
    }

    const textError = validateText(req.body?.text);
    if (textError) return res.status(400).json({ message: textError });

    const sourceError = validateSource(req.body?.source);
    if (sourceError) return res.status(400).json({ message: sourceError });

    const attachmentsError = validateAttachments(req.body.attachments);
    if (attachmentsError) return res.status(400).json({ message: attachmentsError });

    let attachments = [];
    try {
      attachments = await resolveAttachments(req.body.attachments);
    } catch (error) {
      return res.status(error.statusCode || 500).json({ message: error.message || 'فشل التحقق من المرفقات.' });
    }

    const original = await BridgeMessage.findById(id);
    if (!original) return res.status(404).json({ message: 'الرسالة الأصلية غير موجودة.' });

    // الرد بيتسجل كرسالة جديدة، والأصل بيتحوّل answered في نفس الخطوة.
    const bridgeMessage = await BridgeMessage.create({
      role: 'agent',
      source: req.body.source || 'instinct',
      text: req.body.text.trim(),
      status: 'new',
      replyTo: original._id,
      attachments
    });

    original.status = 'answered';
    await original.save();

    await notifyBridge({
      type: 'created',
      role: 'agent',
      source: bridgeMessage.source,
      id: String(bridgeMessage._id),
      // نص الرسالة جوه الحدث نفسه: العميل بيستقبلها لحظي من غير أي طلب زيادة للسيرفر.
      text: bridgeMessage.text,
      createdAt: bridgeMessage.createdAt,
      attachments: bridgeMessage.attachments || []
    });

    res.status(201).json({ message: 'تم حفظ الرد.', bridgeMessage });
  } catch (error) {
    console.error('Error saving bridge reply:', error);
    res.status(500).json({ message: 'فشل حفظ الرد.' });
  }
};

// ---------------------------------------------------------------------------
// مسارات صفحة الأدمن — محمية بنفس adminAuth بتاع باقي المشروع (x-admin-password).
// ---------------------------------------------------------------------------

// GET /bridge/messages?page=1&limit=20&role=&status= — ليستة مرقّمة بدل ما نرجّع كل الرسايل.
export const getMessages = async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Number(req.query.limit) || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);

    // بنرفض بس لما القيمة تتبعت وتبقى مش رقم؛ غيابها معناه القيمة الافتراضية.
    if ((req.query.page !== undefined && Number.isNaN(Number(req.query.page))) ||
        (req.query.limit !== undefined && Number.isNaN(Number(req.query.limit)))) {
      return res.status(400).json({ message: 'page و limit لازم يكونوا أرقام.' });
    }

    const { role, status } = req.query;
    const query = {};
    if (role) {
      if (!['me', 'agent'].includes(role)) {
        return res.status(400).json({ message: 'role لازم تكون me أو agent.' });
      }
      query.role = role;
    }
    if (status) {
      if (!['new', 'seen', 'answered'].includes(status)) {
        return res.status(400).json({ message: 'status لازم تكون new أو seen أو answered.' });
      }
      query.status = status;
    }

    const [messages, total] = await Promise.all([
      BridgeMessage.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      BridgeMessage.countDocuments(query)
    ]);

    res.status(200).json({
      message: 'تم جلب الرسايل.',
      messages,
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      totalMessages: total
    });
  } catch (error) {
    console.error('Error listing bridge messages:', error);
    res.status(500).json({ message: 'فشل جلب الرسايل.' });
  }
};

// POST /bridge/messages — رمضان بيبعت رسالة للوكيل من صفحة الأدمن.
export const sendMessage = async (req, res) => {
  try {
    const unknown = findUnknownField(req.body, ALLOWED_FIELDS.send);
    if (unknown) {
      return res.status(400).json({ message: `حقل غير معروف: ${unknown}` });
    }

    const { text, replyTo, source } = req.body || {};
    const textError = validateText(text);
    if (textError) return res.status(400).json({ message: textError });

    const replyToError = validateReplyTo(replyTo);
    if (replyToError) return res.status(400).json({ message: replyToError });

    const sourceError = validateSource(source);
    if (sourceError) return res.status(400).json({ message: sourceError });

    const attachmentsError = validateAttachments(req.body.attachments);
    if (attachmentsError) return res.status(400).json({ message: attachmentsError });

    let attachments = [];
    try {
      attachments = await resolveAttachments(req.body.attachments);
    } catch (error) {
      return res.status(error.statusCode || 500).json({ message: error.message || 'فشل التحقق من المرفقات.' });
    }

    if (replyTo) {
      const original = await BridgeMessage.findById(replyTo);
      if (!original) return res.status(404).json({ message: 'الرسالة الأصلية غير موجودة.' });
      // لو دي إجابة على سؤال الوكيل، الأصل بيتقفل كـanswered.
      original.status = 'answered';
      await original.save();
    }

    const bridgeMessage = await BridgeMessage.create({
      role: 'me',
      source: source || 'instinct',
      text: text.trim(),
      status: 'new',
      replyTo: replyTo || null,
      attachments
    });

    await notifyBridge({
      type: 'created',
      role: 'me',
      source: bridgeMessage.source,
      id: String(bridgeMessage._id),
      text: bridgeMessage.text,
      createdAt: bridgeMessage.createdAt,
      attachments: bridgeMessage.attachments || []
    });

    res.status(201).json({ message: 'تم إرسال الرسالة.', bridgeMessage });
  } catch (error) {
    console.error('Error sending bridge message from admin:', error);
    res.status(500).json({ message: 'فشل إرسال الرسالة.' });
  }
};

// POST /bridge/messages/:id/seen — تعليم رسالة الوكيل إن رمضان شافها.
export const markSeen = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'id الرسالة غير صالح.' });
    }

    const bridgeMessage = await BridgeMessage.findById(id);
    if (!bridgeMessage) return res.status(404).json({ message: 'الرسالة غير موجودة.' });

    // answered أقوى من seen: لو الرسالة اترد عليها بالفعل منرجعّهاش seen تاني.
    if (bridgeMessage.status !== 'answered') {
      bridgeMessage.status = 'seen';
      await bridgeMessage.save();
    }

    res.status(200).json({ message: 'تم تعليم الرسالة كمقروءة.', bridgeMessage });
  } catch (error) {
    console.error('Error marking bridge message as seen:', error);
    res.status(500).json({ message: 'فشل تعليم الرسالة كمقروءة.' });
  }
};

// DELETE /bridge/messages/:id — حذف رسالة واحدة (تنضيف رسايل تجريبية أو رسالة اتبعتت بالغلط).
export const deleteMessage = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'id الرسالة غير صالح.' });
    }

    const bridgeMessage = await BridgeMessage.findByIdAndDelete(id);
    if (!bridgeMessage) {
      return res.status(404).json({ message: 'الرسالة غير موجودة.' });
    }

    // الردود اللي كانت بتشاور على الرسالة دي بتفضل موجودة، بس بنفضّي replyTo
    // عشان ما يبقاش فيه رابط ميت في الصفحة. الحذف مش بيمسح الردود نفسها.
    await BridgeMessage.updateMany({ replyTo: bridgeMessage._id }, { $set: { replyTo: null } });

    await notifyBridge({ type: 'deleted', id: String(bridgeMessage._id) });

    res.status(200).json({ message: 'تم حذف الرسالة.', bridgeMessage });
  } catch (error) {
    console.error('Error deleting bridge message:', error);
    res.status(500).json({ message: 'فشل حذف الرسالة.' });
  }
};


// ---------------------------------------------------------------------------
// اشتراك Pusher في القناة الخاصة — محمي بنفس adminAuth زي باقي مسارات الأدمن.
// ---------------------------------------------------------------------------

// POST /bridge/pusher/auth — Pusher بينده المسار ده لما الصفحة تحاول تشترك في
// private-bridge-admin، وبنرجّع التوقيع لو الباسورد صح. القناة واحدة بالاسم،
// فأي قناة تانية بترفض عشان محدش يشترك في قنوات تانية بالتوكن ده.
export const authorizeChannel = (req, res) => {
  try {
    const { socket_id: socketId, channel_name: channelName } = req.body || {};

    if (!socketId || !channelName) {
      return res.status(400).json({ message: 'socket_id و channel_name مطلوبين.' });
    }

    if (channelName !== BRIDGE_CHANNEL) {
      return res.status(403).json({ message: 'القناة غير مسموحة.' });
    }

    res.status(200).json(authorizeBridgeChannel(socketId, channelName));
  } catch (error) {
    console.error('Error authorizing bridge channel:', error);
    res.status(500).json({ message: 'فشل التحقق من اشتراك القناة.' });
  }
};


// DELETE /bridge/messages — حذف كل رسايل الجسر مرة واحدة (تنضيف كامل).
// مسار منفصل عن DELETE /bridge/messages/:id، ومحمي بنفس adminAuth.
export const deleteAllMessages = async (req, res) => {
  try {
    const result = await BridgeMessage.deleteMany({});

    await notifyBridge({ type: 'deleted-all', count: result.deletedCount });

    res.status(200).json({
      message: 'تم حذف كل الرسايل.',
      deletedCount: result.deletedCount
    });
  } catch (error) {
    console.error('Error deleting all bridge messages:', error);
    res.status(500).json({ message: 'فشل حذف الرسايل.' });
  }
};
