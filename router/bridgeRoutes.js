import express from 'express';
import {
  askAgent,
  getInbox,
  replyToMessage,
  getMessages,
  getMessageById,
  sendMessage,
  markSeen,
  deleteMessage,
  deleteAllMessages,
  authorizeChannel,
  presignAttachment,
  presignAttachmentAdmin,
  getAttachmentUrl,
  getAttachmentUrlAdmin,
  setupAttachmentCors,
  uploadAttachmentAdmin
} from '../controllers/bridgeController.js';
import bridgeUploadSingle from '../middleware/bridgeUpload.js';
import bridgeAuth, { bridgeRateLimit, bridgeOrAdminAuth } from '../middleware/bridgeAuth.js';
import adminAuth from '../middleware/adminAuth.js';

const router = express.Router();

// كل مسارات الـbridge بتمر من حد الطلبات الأول، عشان المحاولات الغلط
// (بتوكن ناقص أو غلط) نفسها تتحدّ قبل ما توصل للداتابيز.
router.use(bridgeRateLimit);

// مسارات الوكيل (Copilot) — بتوكن x-bridge-token، مش بباسورد الأدمن.
router.post('/ask', bridgeAuth, askAgent);
router.get('/inbox', bridgeAuth, getInbox);
router.post('/reply/:id', bridgeAuth, replyToMessage);

// المرفقات: السيرفر بيوقّع رابط رفع/تنزيل بس، والملف نفسه بيتنقل مباشرة بين
// العميل و R2 — عشان حجم الملف ما يعدّيش على الـfunction (سقف 4.5 ميجا في Vercel).
router.post('/attachments/presign', bridgeAuth, presignAttachment);
router.get('/attachments/url', bridgeAuth, getAttachmentUrl);

// رسالة واحدة بالـid — الأداة بتستخدمها عشان تعرف مرفقات رسالة معيّنة وتنزّلها.
// لازم يتحط قبل /messages/:id بتاع الحذف مش مهم (طريقة مختلفة)، بس قبل أي مسار
// عام على /messages عشان Express يطابقه صح.
router.get('/messages/:id', bridgeAuth, getMessageById);

// مسارات صفحة الأدمن — بنفس الباسورد اللي بيحمي /admin/ai-chat وباقي الأدمن.
router.post('/attachments/admin-presign', adminAuth, presignAttachmentAdmin);
router.get('/attachments/admin-url', adminAuth, getAttachmentUrlAdmin);
router.post('/attachments/setup-cors', adminAuth, setupAttachmentCors);
// الرفع عن طريق السيرفر (multipart) — الصفحة بتستخدم ده بدل الرفع المباشر على R2،
// لأن ضبط CORS على الباكِت محتاج صلاحية إدارية التوكن الحالي مش معاه.
router.post('/attachments/upload', adminAuth, bridgeUploadSingle, uploadAttachmentAdmin);
router.get('/messages', adminAuth, getMessages);
router.post('/messages', adminAuth, sendMessage);
router.post('/messages/:id/seen', adminAuth, markSeen);
router.delete('/messages/:id', adminAuth, deleteMessage);

// حذف كل رسايل الجسر — لازم يتحط بعد مسار الـ:id عشان Express ما يفسّرش
// '/messages' كـid، وهو مسار منفصل تمامًا.
router.delete('/messages', adminAuth, deleteAllMessages);

// اشتراك Pusher في القناة الخاصة — باسورد الأدمن زي باقي مسارات الصفحة.
router.post('/pusher/auth', bridgeOrAdminAuth, authorizeChannel);

export default router;
