import mongoose from 'mongoose';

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
  // الرسالة الأصلية اللي دي رد عليها. null يعني رسالة بداية مش رد.
  replyTo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'BridgeMessage',
    default: null
  },
  // مكان محجوز للمرحلة الجاية (صور/ملفات/فيديو على R2). سايبه فاضي عن قصد
  // عشان ما نغيّرش شكل الرسايل القديمة لما نضيف المرفقات.
  attachments: {
    type: [mongoose.Schema.Types.Mixed],
    default: []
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
