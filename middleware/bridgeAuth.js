import "dotenv/config";
import crypto from "node:crypto";

/**
 * حماية مسارات الوكيل (Copilot) في الـbridge.
 * الفرق عن adminAuth إن دي مش باسورد بشري: التوكن بيتحط في ملف إعدادات على جهاز
 * رمضان (أو في متغير بيئة للتيرمنال)، فمينفعش يتكتب في اللوج أو في الـURL.
 * عشان كده بنقراه من هيدر x-bridge-token بس، ومش بنقبل query param زي adminAuth.
 */

// مقارنة بوقت ثابت عشان ما نسرّبش طول/بداية التوكن من فرق زمن الرد.
const safeEqual = (a, b) => {
  const bufferA = Buffer.from(String(a || ""), "utf8");
  const bufferB = Buffer.from(String(b || ""), "utf8");
  // timingSafeEqual بيرمي استثناء لو الطولين مختلفين، فبنقارن الطول الأول.
  if (bufferA.length !== bufferB.length) return false;
  return crypto.timingSafeEqual(bufferA, bufferB);
};

// حد بسيط لعدد الطلبات في الدقيقة لكل IP.
// العداد في الذاكرة: على Vercel كل instance ليها ذاكرتها، فالحد ده best-effort
// وبيمنع الحلقة المفتوحة أو أي حد بيعيد المحاولة بسرعة، مش حماية ضد هجوم موزّع.
const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 60;
const hits = new Map();

const rateLimit = (req, res, next) => {
  const ip = req.ip || req.headers["x-forwarded-for"] || "unknown";
  const now = Date.now();
  const entry = hits.get(ip);

  if (!entry || now >= entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    entry.count += 1;
    if (entry.count > MAX_REQUESTS_PER_WINDOW) {
      return res.status(429).json({ message: "عدد الطلبات كبير. جرّب تاني بعد دقيقة." });
    }
  }

  // تنظيف بسيط للذاكرة: بنمسح الـIP اللي نافذته خلصت بدل ما الـMap تكبر.
  if (hits.size > 500) {
    for (const [key, value] of hits) {
      if (now >= value.resetAt) hits.delete(key);
    }
  }

  next();
};

const bridgeAuth = (req, res, next) => {
  const SECRET_TOKEN = process.env.BRIDGE_TOKEN;

  // لو المتغير مش متسجل على السيرفر بنرفض الطلب (زي adminAuth بالظبط)،
  // بدل ما نقبل أي حد لما التوكن يبقى فاضي.
  if (!SECRET_TOKEN) {
    console.error("BRIDGE_TOKEN is not configured on the server.");
    return res.status(500).json({
      message: "توكن الـbridge غير مسجّل على السيرفر."
    });
  }

  const providedToken = req.headers["x-bridge-token"];

  if (!providedToken || !safeEqual(providedToken, SECRET_TOKEN)) {
    return res.status(401).json({ message: "توكن الـbridge غير صحيح أو ناقص." });
  }

  next();
};

// الحد بيركب على كل مسارات الوكيل قبل التوكن، عشان المحاولات الغلط نفسها تتحدّ.
export const bridgeRateLimit = rateLimit;

/**
 * حماية مسار اشتراك Pusher: بيقبل توكن الـbridge أو باسورد الأدمن.
 * السبب: الصفحة بتشترك بباسورد الأدمن، وأي برنامج محلي (زي watcher على جهاز رمضان)
 * معاه التوكن بس ومينفعش نديله باسورد الأدمن. القناة نفسها لسه محصورة في authorizeChannel.
 */
export const bridgeOrAdminAuth = (req, res, next) => {
  const adminPassword = req.headers['x-admin-password'] || req.query.pass;
  const secretAdminPass = process.env.ADMIN_AI_PASS;

  if (secretAdminPass && adminPassword === secretAdminPass) return next();

  const providedToken = req.headers['x-bridge-token'];
  const secretToken = process.env.BRIDGE_TOKEN;

  if (!secretToken) {
    console.error('BRIDGE_TOKEN is not configured on the server.');
    return res.status(500).json({ message: 'توكن الـbridge غير مسجّل على السيرفر.' });
  }

  if (providedToken && safeEqual(providedToken, secretToken)) return next();

  return res.status(401).json({ message: 'الاشتراك محتاج توكن الـbridge أو باسورد الأدمن.' });
};

export default bridgeAuth;
