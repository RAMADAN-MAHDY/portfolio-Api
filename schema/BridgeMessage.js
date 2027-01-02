import mongoose from 'mongoose';

// مرفق واحد على الرسالة: المفتاح اللي في R2، والاسم والحجم والنوع اللي
// الصفحة والأداة بيعرضوهم. المفتاح هو الحقيقة الوحيدة المهمة — الباقي وصف.
const bridgeAttachmentSchema = new mongoose.Schema({
  key: {
    type: String,
    required: [true, 'مفتاح المرفق مطلوب.'],
    trim: true,
    maxlength: [300, 'مفتاح المرفق أطول من الحد المسموح.']
  },
  name: {
    type: String,
    required: [true, 'اسم المرفق مطلوب.'],
    trim: true,
    maxlength: [200, 'اسم المرفق أطول من الحد المسموح (200 حرف).']
  },
  size: {
    type: Number,
    required: [true, 'حجم المرفق مطلوب.'],
    min: [0, 'حجم المرفق مش ممكن يكون سالب.']
  },
  type: {
    type: String,
    required: [true, 'نوع المرفق مطلوب.'],
    trim: true,
    maxlength: [120, 'نوع المرفق أطول من الحد المسموح.']
  }
}, { _id: false });

// صندوق الرسايل بين رمضان والوكيل (Copilot) اللي شغال في التيرمنال.
// الرسالة الواحدة ليها اتجاه واحد بس، والرد بيبقى رسالة تانية مربوطة بالأصل عن طريق replyTo،
// عشان يفضل عندنا سجل كامل بالترتيب ومحدش يحتاج يعدّل رسالة بعد ما اتبعتت.
const bridgeMessageSchema = new mongoose.Schema({
  role: {
    type: String,
    enum: ['me', 'agent'],
    required: [true, 'جهة الرسالة مطلوبة (me أو agent).']
  },
  text: {
    type: String,
    required: [true, 'نص الرسالة مطلوب.'],
    trim: true,
    minlength: [1, 'الرسالة لا يمكن أن تكون فارغة.'],
    maxlength: [20000, 'نص الرسالة أطول من الحد المسموح (20000 حرف).']
  },
  // مين اللي بعت الرسالة من ناحية الوكيل: Instinct (المساعد الأساسي) أو Copilot
  // (أداة الكوبايلوت في الترمينال). الرسايل القديمة بتتقري instinct افتراضيًا.
  source: {
    type: String,
    enum: ['instinct', 'copilot'],
    default: 'instinct'
  },
  status: {
    type: String,
    enum: ['new', 'seen', 'answered'],
    default: 'new'
  },
  // مين قرأ الرسالة فعلاً: instinct و/أو copilot. بنستخدم $addToSet عشان
  // ما يتكررش نفس القارئ، والرسايل القديمة بتفضل بمصفوفة فاضية (مفيش معلومة).
  seenBy: {
    type: [String],
    enum: ['instinct', 'copilot'],
    default: []
  },
  // الرسالة الأصلية اللي دي رد عليها. null يعني رسالة بداية مش رد.
  replyTo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'BridgeMessage',
    default: null
  },
  // مرفقات الرسالة (صور/ملفات/فيديو على R2). الرسايل القديمة بتفضل بمصفوفة فاضية،
  // فشكل الرد في الـAPI ما اتغيّرش عليها.
  attachments: {
    type: [bridgeAttachmentSchema],
    default: [],
    validate: {
      validator: (value) => Array.isArray(value) && value.length <= 5,
      message: 'أقصى عدد مرفقات في الرسالة الواحدة 5.'
    }
  }
}, {
  timestamps: true
});

// الصفحة بتقرأ الأحدث أولاً دايماً، والأداة بتقرأ الأقدم أولاً من نقطة معيّنة،
// فالفهرس على createdAt هو اللي بيخدم الاتنين.
bridgeMessageSchema.index({ createdAt: -1 });
// كويري الـinbox بيدور على رسايل جهة معيّنة بحالة معيّنة، فالفهرس المركّب بيغطيها.
bridgeMessageSchema.index({ role: 1, status: 1, createdAt: 1 });

const BridgeMessage = mongoose.model('BridgeMessage', bridgeMessageSchema);

export default BridgeMessage;
