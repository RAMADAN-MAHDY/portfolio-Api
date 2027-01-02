import Pusher from 'pusher';
import 'dotenv/config';

// عميل Pusher خاص بالجسر بس.
// ليه ملف جديد ومش بنستخدم pusher/Pusher.js القديم؟ عشان الشات القديم شغال على Railway
// وبطريقة trigger من غير await، ومش عايزين نلمسه ولا نغيّر سلوكه. الجسر هنا محتاج
// نسخة بنعملها await عشان على Vercel الـfunction بتتجمد بعد الرد وطلب Pusher بيضيع.
const pusher = new Pusher({
  appId: process.env.appId,
  key: process.env.key,
  secret: process.env.secret,
  cluster: process.env.cluster,
  useTLS: true
});

// قناة private: محدش يقدر يشترك فيها غير بعد ما يعدي على auth endpoint محمي بباسورد الأدمن.
export const BRIDGE_CHANNEL = 'private-bridge-admin';

// اسم الحدث اللي الصفحة بتستناه. أي تغيير في الرسايل بيبعت نفس الحدث،
// والصفحة بتعيد الجلب بدل ما تحاول تدمج التغيير بنفسها.
export const BRIDGE_EVENT = 'bridge-update';

// بنرجّع true/false بدل ما نرمي استثناء: فشل الإشعار مينفعش يخلي حفظ الرسالة يفشل.
export const notifyBridge = async (payload) => {
  try {
    await pusher.trigger(BRIDGE_CHANNEL, BRIDGE_EVENT, payload);
    return true;
  } catch (error) {
    console.error('Bridge pusher trigger failed:', error?.message || error);
    return false;
  }
};

// توقيع اشتراك القناة الخاص (socket_id + channel_name) بمفتاح الـsecret.
export const authorizeBridgeChannel = (socketId, channelName) =>
  pusher.authorizeChannel(socketId, channelName);

export default pusher;
