#!/usr/bin/env node
// bridge-cli — أداة صغيرة تربط وكيل الترمينال (Copilot) بصندوق رسايل رمضان على الباك اند.
// ملف واحد، Node 18+، من غير أي مكتبات خارجية (fetch وfs مدمجين).
//
// الأوامر:
//   node bridge-cli.mjs setup                  حفظ الرابط والتوكن في ~/.bridge/config.json
//   node bridge-cli.mjs setup --url ... --token ...   نفس الحفظ من غير أي سؤال (للوكيل)
//   node bridge-cli.mjs check                  طباعة الرسايل الجديدة من رمضان
//   node bridge-cli.mjs reply <id> "النص"      الرد على رسالة
//   node bridge-cli.mjs reply <id> "النص" --file <مسار>   رد مع مرفق (أو أكثر)
//   node bridge-cli.mjs ask "النص" --file <مسار>           سؤال/رسالة مع مرفق
//   node bridge-cli.mjs download <messageId>    تنزيل مرفقات رسالة
//   node bridge-cli.mjs watch                  متابعة مستمرة (كل 10 ثواني)
//
// ترتيب قراءة الإعدادات: متغيرات البيئة BRIDGE_API_URL و BRIDGE_TOKEN الأول،
// وبعدين ملف ~/.bridge/config.json. يعني الوكيل يقدر يشتغل من غير أي ملف ولا إدخال
// لو البيئة فيها المتغيرين، ورمضان يقدر يشتغل بالملف العادي زي الأول.

import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const CONFIG_DIR = join(homedir(), '.bridge');
const CONFIG_PATH = join(CONFIG_DIR, 'config.json');
const STATE_PATH = join(CONFIG_DIR, 'state.json');
const WATCH_INTERVAL_MS = 10 * 1000;
const MAX_TEXT_LENGTH = 20000;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

// نفس الأنواع اللي السيرفر بيقبلها، مربوطة بالامتداد عشان الأداة تعرف
// تحدد Content-Type من غير مكتبات.
const CONTENT_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// رسايل عربية واضحة لكل نوع خطأ، عشان الوكيل أو رمضان يفهم المشكلة من غير ما يقرا stack trace.
function fail(message) {
  console.error(`خطأ: ${message}`);
  process.exit(1);
}

// بنقرا متغيرات البيئة الأول. القيمة الفاضية بتتعامل كأنها مش موجودة،
// عشان سطر زي BRIDGE_TOKEN= في ملف .env ما يبقاش إعداد صالح بالغلط.
function readEnv() {
  const baseUrl = (process.env.BRIDGE_API_URL || '').trim();
  const token = (process.env.BRIDGE_TOKEN || '').trim();
  return { baseUrl, token };
}

function loadConfig() {
  const env = readEnv();

  // لو فيه أي متغير بيئة متحدد، لازم الاتنين يكونوا موجودين: الاعتماد على واحد
  // بس بيخلّي الأداة تضرب السيرفر بتوكن ناقص وترجّع 401 مش مفهوم.
  if (env.baseUrl || env.token) {
    if (!env.baseUrl || !env.token) {
      fail('متغيرات البيئة ناقصة: لو استخدمت BRIDGE_API_URL لازم تحدد BRIDGE_TOKEN كمان، والعكس.');
    }
    return { baseUrl: env.baseUrl.replace(/\/+$/, ''), token: env.token };
  }

  if (!existsSync(CONFIG_PATH)) {
    fail('مفيش إعدادات. يا تحدد BRIDGE_API_URL و BRIDGE_TOKEN في البيئة، يا تشغّل: node bridge-cli.mjs setup');
  }

  let config;
  try {
    config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    fail(`ملف الإعدادات مش مقروء أو مش JSON صالح: ${CONFIG_PATH}`);
  }

  if (!config.baseUrl || !config.token) {
    fail('ملف الإعدادات ناقص: لازم يكون فيه baseUrl و token. شغّل setup تاني.');
  }

  return {
    baseUrl: String(config.baseUrl).replace(/\/+$/, ''),
    token: String(config.token),
  };
}

function loadState() {
  if (!existsSync(STATE_PATH)) return { lastSeenAt: null, seenIds: [] };
  try {
    const state = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    return {
      lastSeenAt: state.lastSeenAt || null,
      seenIds: Array.isArray(state.seenIds) ? state.seenIds : [],
    };
  } catch {
    return { lastSeenAt: null, seenIds: [] };
  }
}

function saveState(state) {
  try {
    // بنحتفظ بآخر 200 id بس عشان الملف ما يكبرش.
    const trimmed = { lastSeenAt: state.lastSeenAt, seenIds: state.seenIds.slice(-200) };
    writeFileSync(STATE_PATH, JSON.stringify(trimmed), { mode: 0o600 });
  } catch {
    // مفيش داعي نكسر الأداة لو الحفظ فشل.
  }
}

// بنضيف ?after= لو عندنا آخر وقت شفناه، عشان ما نضيّعش رسالة اتعلّمت "مقروءة" قبل كده.
async function api(config, path, options = {}) {
  const url = `${config.baseUrl}${path}`;
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-bridge-token': config.token,
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    fail(`مش قادر أوصل للسيرفر (${config.baseUrl}). اتأكد من النت ومن الرابط. التفاصيل: ${error.message}`);
  }

  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { message: raw.slice(0, 200) };
  }

  if (response.status === 401) {
    fail('التوكن مرفوض (401). التوكن غلط أو اتغيّر — شغّل setup وحط التوكن الجديد من رمضان.');
  }
  if (response.status === 429) {
    fail('عدد الطلبات كبير (429). استنى دقيقة وجرب تاني.');
  }
  if (!response.ok) {
    fail(`السيرفر رجّع ${response.status}: ${data.message || 'خطأ غير معروف'}`);
  }

  return data;
}

function formatTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
}

// اسم صاحب الرسالة بشكل صريح ومش قابل للخلط:
// role=me معناها المستخدم (رمضان)، وأي رسالة من جهة الوكيل بتتقري من source
// (instinct أو copilot). الحقلين دايماً راجعين من الـAPI، فمفيش تخمين هنا.
function senderName(message) {
  if (message.role === 'me') return 'User';
  return message.source === 'copilot' ? 'Copilot' : 'Instinct';
}

function printMessage(message, index) {
  const who = senderName(message);
  console.log(`\n[${index}] المرسل: ${who} — ${formatTime(message.createdAt)} — ${message.status}`);
  console.log(`    from: ${who} (role=${message.role}, source=${message.source || 'instinct'})`);
  console.log(`    id: ${message._id}`);
  console.log(`    ${message.text.replace(/\n/g, '\n    ')}`);

  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length) {
    console.log(`    مرفقات (${attachments.length}):`);
    attachments.forEach((attachment) => {
      console.log(`      - ${attachment.name} (${formatBytes(attachment.size)})`);
    });
    console.log(`    للتنزيل: node bridge-cli.mjs download ${message._id}`);
  }
}

async function fetchInbox(config) {
  const state = loadState();
  // markSeen=true معناها إننا قرينا الرسايل فعلاً، فالسيرفر بيعلّمها مقروءة.
  // من غيرها القراءة ما بتغيّرش حالة حاجة (أكتر من قارئ بيقروا نفس الـinbox).
  // reader= بيقول للسيرفر مين اللي قرا، عشان الصفحة تعرض «قرأها: Copilot» أو «Instinct».
  // الأداة دي بتاعة وكيل الترمينال، فالافتراضي copilot (BRIDGE_READER يقدر يغيّره).
  const reader = (process.env.BRIDGE_READER || 'copilot').trim() === 'instinct' ? 'instinct' : 'copilot';
  // includeAgent=true معناها هات المحادثة كلها (رسايل رمضان + ردود Instinct/Copilot)،
  // مش رسايل رمضان بس. من غيرها الوكيل بيشوف نص المحادثة ويفتكر كل حاجة من المستخدم.
  const query = state.lastSeenAt
    ? `?after=${encodeURIComponent(state.lastSeenAt)}&limit=50&markSeen=true&reader=${reader}&includeAgent=true`
    : `?limit=50&markSeen=true&reader=${reader}&includeAgent=true`;

  const data = await api(config, `/bridge/inbox${query}`);
  const messages = Array.isArray(data.messages) ? data.messages : [];

  // بنفلتر اللي شفناه قبل كده بالـid، وبنحدّث آخر وقت و ids المقروءة.
  const seen = new Set(state.seenIds);
  const fresh = messages.filter((message) => !seen.has(message._id));

  if (messages.length > 0) {
    const newest = messages[messages.length - 1];
    saveState({
      lastSeenAt: newest.createdAt || state.lastSeenAt,
      seenIds: [...state.seenIds, ...fresh.map((message) => message._id)],
    });
  }

  return fresh;
}

// بندعم الشكلين: --url value و --url=value، عشان الوكيل يكتب اللي يريحه.
function readFlag(args, name) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === `--${name}`) {
      const value = args[index + 1];
      return typeof value === 'string' ? value : '';
    }
    if (arg.startsWith(`--${name}=`)) {
      return arg.slice(name.length + 3);
    }
  }
  return '';
}

function saveConfig(baseUrl, token) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_PATH, JSON.stringify({ baseUrl, token }, null, 2));
  try {
    chmodSync(CONFIG_PATH, 0o600);
    chmodSync(CONFIG_DIR, 0o700);
  } catch {
    // على ويندوز الصلاحيات مش بتتظبط بنفس الطريقة.
  }
}

async function commandSetup(args = []) {
  const env = readEnv();

  // ترتيب القيم: الـflag الأول (أحدث قرار)، بعده متغير البيئة، وأخيرًا السؤال التفاعلي.
  let baseUrl = (readFlag(args, 'url') || env.baseUrl).trim();
  let token = (readFlag(args, 'token') || env.token).trim();

  // لو الاتنين متوفرين من غير سؤال، منفتحش readline خالص: الجلسة اللي مش بتستقبل
  // إدخال تفاعلي (زي وكيل الترمينال) بتوقف عند أول سؤال، وده كان سبب المشكلة.
  if (!baseUrl || !token) {
    if (!input.isTTY) {
      fail('مفيش إدخال تفاعلي في الجلسة دي. حدد القيم صريح: node bridge-cli.mjs setup --url <الرابط> --token <التوكن>');
    }

    const rl = createInterface({ input, output });
    try {
      if (!baseUrl) {
        baseUrl = (await rl.question('رابط الـAPI (مثال https://portfolio-api-three-murex.vercel.app): ')).trim();
      }
      if (!token) {
        token = (await rl.question('توكن الـbridge (BRIDGE_TOKEN): ')).trim();
      }
    } finally {
      rl.close();
    }
  }

  if (!baseUrl || !token) {
    fail('الرابط والتوكن مطلوبين الاتنين.');
  }

  saveConfig(baseUrl, token);

  console.log(`\nتمام. الإعدادات اتحفظت في ${CONFIG_PATH}`);
  console.log('جرّب دلوقتي: node bridge-cli.mjs check');
}

async function commandCheck() {
  const config = loadConfig();
  const messages = await fetchInbox(config);

  if (messages.length === 0) {
    console.log('مفيش رسايل جديدة من رمضان.');
    return;
  }

  console.log(`عندك ${messages.length} رسالة جديدة من رمضان:`);
  messages.forEach((message, index) => printMessage(message, index + 1));
  console.log('\nللرد: node bridge-cli.mjs reply <id> "النص"');
}

// بنفصل الـflags عن النص: --file بياخد مسار، وأي حاجة تانية بتتحسب جزء من النص.
// بندعم --file path و --file=path.
function splitArgs(args) {
  const files = [];
  const textParts = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--file') {
      const value = args[index + 1];
      if (value) {
        files.push(value);
        index += 1;
      }
      continue;
    }
    if (arg.startsWith('--file=')) {
      files.push(arg.slice('--file='.length));
      continue;
    }
    textParts.push(arg);
  }

  return { files, text: textParts.join(' ') };
}

// بيرفع ملف واحد على R2 برابط موقّع من السيرفر، وبيرجّع الوصف اللي بيتحفظ مع الرسالة.
// الملف نفسه بيروح من الجهاز لـR2 مباشرة، مش عن طريق الـAPI.
async function uploadAttachment(config, filePath) {
  const fullPath = resolve(filePath);
  if (!existsSync(fullPath)) fail(`الملف مش موجود: ${filePath}`);

  const stats = statSync(fullPath);
  if (!stats.isFile()) fail(`المسار ده مش ملف: ${filePath}`);
  if (stats.size === 0) fail(`الملف فاضي: ${filePath}`);
  if (stats.size > MAX_ATTACHMENT_BYTES) {
    fail(`الملف أكبر من ${formatBytes(MAX_ATTACHMENT_BYTES)}: ${filePath}`);
  }

  const name = basename(fullPath);
  const type = CONTENT_TYPES[extname(fullPath).toLowerCase()];
  if (!type) fail(`نوع الملف غير مسموح: ${name} — المسموح: صور، فيديو mp4/webm/mov، pdf، txt، md، csv، json، zip، ملفات أوفيس.`);

  const presign = await api(config, '/bridge/attachments/presign', {
    method: 'POST',
    body: JSON.stringify({ name, size: stats.size, type }),
  });

  const upload = await fetch(presign.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': type },
    body: readFileSync(fullPath),
  });

  if (!upload.ok) {
    fail(`فشل رفع الملف ${name} (${upload.status}). جرّب تاني.`);
  }

  return { key: presign.key, name, size: stats.size, type };
}

// بيرفع كل الملفات المطلوبة، ويرفض لو العدد عدّى حد الرسالة الواحدة.
async function uploadAttachments(config, filePaths) {
  if (filePaths.length > MAX_ATTACHMENTS) {
    fail(`أقصى عدد مرفقات في الرسالة الواحدة ${MAX_ATTACHMENTS}.`);
  }

  const attachments = [];
  for (const filePath of filePaths) {
    const attachment = await uploadAttachment(config, filePath);
    console.log(`اترفع: ${attachment.name} (${formatBytes(attachment.size)})`);
    attachments.push(attachment);
  }
  return attachments;
}

async function commandReply(id, args = []) {
  if (!id) fail('لازم تحدد id الرسالة. مثال: node bridge-cli.mjs reply 6b38d2... "تم"');

  const { files, text } = splitArgs(args);
  if (!text || !text.trim()) fail('لازم تكتب نص الرد.');

  const config = loadConfig();
  const payload = { text: text.trim(), source: 'copilot' };

  if (payload.text.length > MAX_TEXT_LENGTH) {
    fail(`النص أطول من الحد المسموح (${MAX_TEXT_LENGTH} حرف).`);
  }

  if (files.length) {
    payload.attachments = await uploadAttachments(config, files);
  }

  const data = await api(config, `/bridge/reply/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  console.log(`تم إرسال الرد. id: ${data?.bridgeMessage?._id || '-'}`);
}

async function commandAsk(args = []) {
  const { files, text } = splitArgs(args);
  if (!text || !text.trim()) fail('لازم تكتب نص الرسالة. مثال: node bridge-cli.mjs ask "خلصت الشغل"');

  const config = loadConfig();
  const payload = { text: text.trim(), source: 'copilot' };

  if (payload.text.length > MAX_TEXT_LENGTH) {
    fail(`النص أطول من الحد المسموح (${MAX_TEXT_LENGTH} حرف).`);
  }

  if (files.length) {
    payload.attachments = await uploadAttachments(config, files);
  }

  const data = await api(config, '/bridge/ask', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  console.log(`تم إرسال الرسالة لرمضان. id: ${data?.bridgeMessage?._id || '-'}`);
}

// تنزيل مرفقات رسالة: بيجيب الرسالة بالـid، وبعدين رابط موقّع لكل مرفق،
// وبينزّلهم في مجلد (الافتراضي: مجلد الشغل الحالي).
async function commandDownload(messageId, args = []) {
  if (!messageId) fail('لازم تحدد id الرسالة. مثال: node bridge-cli.mjs download 6b38ec2f...');

  const { text: dirArg } = splitArgs(args);
  const outDir = resolve(dirArg.trim() || '.');
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  const config = loadConfig();
  const data = await api(config, `/bridge/messages/${encodeURIComponent(messageId)}`);
  const message = data.bridgeMessage;
  const attachments = Array.isArray(message?.attachments) ? message.attachments : [];

  if (!attachments.length) fail('الرسالة دي مفيهاش مرفقات.');

  for (const attachment of attachments) {
    const link = await api(
      config,
      `/bridge/attachments/url?key=${encodeURIComponent(attachment.key)}&name=${encodeURIComponent(attachment.name)}`
    );

    const response = await fetch(link.url);
    if (!response.ok) fail(`فشل تنزيل ${attachment.name} (${response.status}).`);

    // بنشيل أي حرف خطر من الاسم عشان ما نكتبش برّه المجلد المطلوب.
    const safeName = basename(attachment.name).replace(/[\\/:*?"<>|]/g, '_') || 'attachment';
    const target = join(outDir, safeName);
    writeFileSync(target, Buffer.from(await response.arrayBuffer()));

    console.log(`اتنزّل: ${target} (${formatBytes(attachment.size)})`);
  }
}

async function commandWatch() {
  const config = loadConfig();
  console.log('بتابع رسايل رمضان كل 10 ثواني. للخروج: Ctrl+C');

  let stopped = false;
  process.on('SIGINT', () => {
    stopped = true;
    console.log('\nاتوقفت المتابعة.');
    process.exit(0);
  });

  while (!stopped) {
    try {
      const messages = await fetchInbox(config);
      for (const message of messages) {
        console.log(`\n=== رسالة جديدة من ${senderName(message)} — ${formatTime(message.createdAt)} ===`);
        printMessage(message, 1);
        console.log('للرد: node bridge-cli.mjs reply ' + message._id + ' "النص"');
      }
    } catch (error) {
      // في المتابعة بنطبع الخطأ ونكمل، بدل ما نقفل الأداة على أول هزة نت.
      console.error(`تحذير: ${error?.message || error}`);
    }

    await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS));
  }
}

function printUsage() {
  console.log(`bridge-cli — صندوق رسايل رمضان للوكيل

الاستخدام:
  node bridge-cli.mjs setup                  حفظ الرابط والتوكن مرة واحدة (بيسأل)
  node bridge-cli.mjs setup --url <الرابط> --token <التوكن>   حفظ من غير أي سؤال
  node bridge-cli.mjs check                  طباعة الرسايل الجديدة من رمضان
  node bridge-cli.mjs reply <id> "النص" --file <مسار>   رد مع مرفق (ممكن تكرر --file)
  node bridge-cli.mjs ask "النص" --file <مسار>           رسالة مع مرفق
  node bridge-cli.mjs download <messageId> [مجلد]       تنزيل مرفقات رسالة
  node bridge-cli.mjs watch                  متابعة مستمرة كل 10 ثواني

بدل ما تحفظ في ملف، تقدر تحدد BRIDGE_API_URL و BRIDGE_TOKEN في البيئة،
والأداة بتقراهم قبل الملف في كل الأوامر.`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);

  switch (command) {
    case 'setup':
      await commandSetup(rest);
      break;
    case 'check':
      await commandCheck();
      break;
    case 'reply':
      await commandReply(rest[0], rest.slice(1));
      break;
    case 'ask':
      await commandAsk(rest);
      break;
    case 'download':
      await commandDownload(rest[0], rest.slice(1));
      break;
    case 'watch':
      await commandWatch();
      break;
    default:
      printUsage();
      if (command) fail(`أمر غير معروف: ${command}`);
  }
}

main().catch((error) => fail(error?.message || String(error)));
