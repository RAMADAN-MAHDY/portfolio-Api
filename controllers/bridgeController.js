import mongoose from 'mongoose';
import BridgeMessage from '../schema/BridgeMessage.js';
import { notifyBridge, authorizeBridgeChannel, BRIDGE_CHANNEL } from '../pusher/bridgePusher.js';

// حدود النص متكررة في الـschema كمان، لكن هنا بنرفض الطلب قبل ما نوصل للداتابيز
// عشان الرد يبقى رسالة عربية واضحة بدل خطأ Validation من Mongoose.
const MAX_TEXT_LENGTH = 20000;
const MAX_PAGE_SIZE = 50;
const DEFAULT_PAGE_SIZE = 20;

// الحقول المسموحة في كل نوع طلب. أي حقل زيادة بيترفض بدل ما يتجاهل بصمت،
// عشان لو حد كتب اسم حقل غلط (txt بدل text مثلاً) ياخد خطأ فوراً مش رسالة فاضية.
const ALLOWED_FIELDS = {
  ask: ['text', 'replyTo', 'source'],
  reply: ['text', 'source'],
  send: ['text', 'replyTo', 'source']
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
      replyTo: replyTo || null
    });

    // إشعار لحظي لصفحة الأدمن. بنستنى الـtrigger (await) لأن على Vercel الـfunction
    // بتتجمد بعد الرد، فأي طلب مش مستني بيضيع قبل ما يوصل Pusher.
    await notifyBridge({ type: 'created', role: 'agent', source: bridgeMessage.source, id: String(bridgeMessage._id) });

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
    const limit = Math.min(Number(req.query.limit) || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);

    if (req.query.limit !== undefined && Number.isNaN(Number(req.query.limit))) {
      return res.status(400).json({ message: 'limit لازم يكون رقم.' });
    }

    const query = { role: 'me' };

    if (after) {
      const afterDate = new Date(after);
      if (Number.isNaN(afterDate.getTime())) {
        return res.status(400).json({ message: 'after لازم يكون تاريخ صالح (ISO).' });
      }
      // بعد نقطة زمنية معيّنة بنرجّع كل حاجة (حتى اللي اتقرت) عشان الوكيل يقدر يعيد بناء السياق.
      query.createdAt = { $gt: afterDate };
    } else {
      query.status = 'new';
    }

    const messages = await BridgeMessage.find(query)
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean();

    // تعليم الرسايل كمقروءة بعد ما اتسلّمت، عشان الاستدعاء الجاي من غير after يرجع الفاضي
    // بدل ما يرجّع نفس الرسايل كل مرة.
    const unreadIds = messages.filter((item) => item.status === 'new').map((item) => item._id);
    if (unreadIds.length) {
      await BridgeMessage.updateMany({ _id: { $in: unreadIds } }, { $set: { status: 'seen' } });
    }

    res.status(200).json({
      message: 'تم جلب الرسايل.',
      count: messages.length,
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

    const original = await BridgeMessage.findById(id);
    if (!original) return res.status(404).json({ message: 'الرسالة الأصلية غير موجودة.' });

    // الرد بيتسجل كرسالة جديدة، والأصل بيتحوّل answered في نفس الخطوة.
    const bridgeMessage = await BridgeMessage.create({
      role: 'agent',
      source: req.body.source || 'instinct',
      text: req.body.text.trim(),
      status: 'new',
      replyTo: original._id
    });

    original.status = 'answered';
    await original.save();

    await notifyBridge({ type: 'created', role: 'agent', source: bridgeMessage.source, id: String(bridgeMessage._id) });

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

    if (Number.isNaN(Number(req.query.page)) || Number.isNaN(Number(req.query.limit))) {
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
      replyTo: replyTo || null
    });

    await notifyBridge({ type: 'created', role: 'me', source: bridgeMessage.source, id: String(bridgeMessage._id) });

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
