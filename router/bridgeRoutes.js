import express from 'express';
import {
  askAgent,
  getInbox,
  replyToMessage,
  getMessages,
  sendMessage,
  markSeen,
  deleteMessage,
  deleteAllMessages,
  authorizeChannel
} from '../controllers/bridgeController.js';
import bridgeAuth, { bridgeRateLimit } from '../middleware/bridgeAuth.js';
import adminAuth from '../middleware/adminAuth.js';

const router = express.Router();

// كل مسارات الـbridge بتمر من حد الطلبات الأول، عشان المحاولات الغلط
// (بتوكن ناقص أو غلط) نفسها تتحدّ قبل ما توصل للداتابيز.
router.use(bridgeRateLimit);

// مسارات الوكيل (Copilot) — بتوكن x-bridge-token، مش بباسورد الأدمن.
router.post('/ask', bridgeAuth, askAgent);
router.get('/inbox', bridgeAuth, getInbox);
router.post('/reply/:id', bridgeAuth, replyToMessage);

// مسارات صفحة الأدمن — بنفس الباسورد اللي بيحمي /admin/ai-chat وباقي الأدمن.
router.get('/messages', adminAuth, getMessages);
router.post('/messages', adminAuth, sendMessage);
router.post('/messages/:id/seen', adminAuth, markSeen);
router.delete('/messages/:id', adminAuth, deleteMessage);

// حذف كل رسايل الجسر — لازم يتحط بعد مسار الـ:id عشان Express ما يفسّرش
// '/messages' كـid، وهو مسار منفصل تمامًا.
router.delete('/messages', adminAuth, deleteAllMessages);

// اشتراك Pusher في القناة الخاصة — باسورد الأدمن زي باقي مسارات الصفحة.
router.post('/pusher/auth', adminAuth, authorizeChannel);

export default router;
