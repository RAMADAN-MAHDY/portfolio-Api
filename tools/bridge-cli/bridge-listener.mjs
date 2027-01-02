#!/usr/bin/env node
// bridge-listener.mjs — مستمع صندوق السويتش (Switch bridge) للـCopilot.
//
// الفكرة: البرنامج بيفضل مفتوح في الترمينال. بيشترك في قناة Pusher الخاصة
// بالصفحة، وأول ما تيجي رسالة جديدة من رمضان (role=me) بينفّذ أمر Copilot
// غير تفاعلي ويرد على نفس الرسالة في السويتش باسم copilot.
//
// التشغيل:
//   BRIDGE_TOKEN=... \
//   BRIDGE_API=https://portfolio-api-three-murex.vercel.app \
//   COPILOT_CMD='copilot -p' \
//   node bridge-listener.mjs
//
// المتغيرات (كلها من env، مفيش أي سر في الملف):
//   BRIDGE_TOKEN        إجباري. نفس توكن الجسر.
//   BRIDGE_API          افتراضي https://portfolio-api-three-murex.vercel.app
//   COPILOT_CMD         افتراضي "copilot -p". النص بيتحط كوسيط واحد في آخره.
//   PUSHER_KEY/CLUSTER  افتراضهم قيم المشروع، مش سر.
//   BRIDGE_CHANNEL      افتراضي private-bridge-admin
//   COPILOT_TIMEOUT_MS  افتراضي 300000 (5 دقايق) وبعدها نقتل العملية.
//
// ملاحظات مهمة:
// - مفيش أي مكتبة خارجية: WebSocket مدمج في Node 22 (global WebSocket).
// - بنتجاهل أي رسالة role=agent (يعني رسايله هو أو رسايل Instinct) عشان ما يردش على نفسه.
// - بنتجاهل أي رسالة قديمة اتعملت قبل ما البرنامج يشتغل، عشان ما يردش على تاريخ المحادثة.
// - لو الاتصال قطع، بيعيد المحاولة بفاصل بيكبر تدريجياً لحد 30 ثانية.

import { spawn } from 'node:child_process';

const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || '';
const BRIDGE_API = (process.env.BRIDGE_API || 'https://portfolio-api-three-murex.vercel.app').replace(/\/+$/, '');
const PUSHER_KEY = process.env.PUSHER_KEY || '94fa924d96cbc262de56';
const PUSHER_CLUSTER = process.env.PUSHER_CLUSTER || 'eu';
const CHANNEL = process.env.BRIDGE_CHANNEL || 'private-bridge-admin';
const EVENT_NAME = 'bridge-update';
const COPILOT_CMD = process.env.COPILOT_CMD || 'copilot -p';
const COPILOT_TIMEOUT_MS = Number(process.env.COPILOT_TIMEOUT_MS || 300000);
const MAX_SEEN = 200;

if (!BRIDGE_TOKEN) {
  console.error('BRIDGE_TOKEN مش موجود في البيئة. شغّل البرنامج بالتوكن زي المثال في أول الملف.');
  process.exit(1);
}

// وقت بدء التشغيل: أي رسالة أقدم من كده بتتجاهل (تاريخ المحادثة مش شغلنا).
const startedAt = Date.now();

const seenIds = new Set();
const seenOrder = [];

let socket = null;
let reconnectDelay = 2000;
let busy = false;

const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

// منع التكرار: نفس الرسالة ممكن توصل أكتر من مرة لو الاتصال اتقطع ورجع.
function remember(id) {
  if (seenIds.has(id)) return false;
  seenIds.add(id);
  seenOrder.push(id);
  if (seenOrder.length > MAX_SEEN) {
    const oldest = seenOrder.shift();
    seenIds.delete(oldest);
  }
  return true;
}

// Pusher بيطلب توثيق للقناة الخاصة: بنبعت socket_id على مسار /bridge/pusher/auth
// بالتوكن، والسيرفر بيرجّع سلسلة التوثيق اللي بتروح في رسالة الاشتراك.
async function authorizeChannel(socketId) {
  const response = await fetch(`${BRIDGE_API}/bridge/pusher/auth`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-bridge-token': BRIDGE_TOKEN
    },
    body: new URLSearchParams({ socket_id: socketId, channel_name: CHANNEL }).toString()
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.auth) {
    throw new Error(`فشل توثيق القناة (${response.status}): ${data.message || 'بدون رسالة'}`);
  }
  return data.auth;
}

// تنفيذ أمر Copilot: COPILOT_CMD ممكن يكون فيه مسافات (زي "copilot -p")،
// فبنقسّمه لكلمات والنص بيتحط كوسيط واحد في الآخر.
function runCopilot(text) {
  const parts = COPILOT_CMD.split(' ').filter(Boolean);
  const command = parts[0];
  const args = [...parts.slice(1), text];

  // عملية Copilot مش محتاجة توكن الجسر: البرنامج هو اللي بيبعت الرد، مش هي.
  // بنشيل BRIDGE_TOKEN من البيئة اللي بتورّثها العملية عشان السر ما يتسرّبش
  // لأي أداة أو سجل أو سكربت بيشتغل جواها.
  const childEnv = { ...process.env };
  delete childEnv.BRIDGE_TOKEN;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Copilot عدّى ${Math.round(COPILOT_TIMEOUT_MS / 1000)} ثانية واتقتل.`));
    }, COPILOT_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`مقدرتش أشغّل الأمر "${command}": ${error.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(`Copilot خرج بكود ${code}: ${stderr.trim().slice(0, 500) || 'بدون تفاصيل'}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

// الرد على نفس الرسالة: replyTo = id الرسالة الأصلية، والمصدر copilot عشان
// الصفحة تعرض اسم Copilot مش Instinct.
async function sendReply(replyTo, text) {
  const response = await fetch(`${BRIDGE_API}/bridge/ask`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-bridge-token': BRIDGE_TOKEN
    },
    body: JSON.stringify({ text, source: 'copilot', replyTo })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`فشل إرسال الرد (${response.status}): ${data.message || 'بدون رسالة'}`);
  }
  return data.bridgeMessage;
}

// كل رسالة جديدة من رمضان بتمر من هنا.
async function handleMessage(payload) {
  const message = payload || {};

  // رسايل الوكلاء (Instinct أو Copilot نفسه) مش محتاجة رد.
  if (message.role !== 'me') return;
  if (!message.id || !message.text) return;

  // أي رسالة اتعملت قبل تشغيل البرنامج بتتجاهل.
  const createdAt = Date.parse(message.createdAt || '');
  if (Number.isFinite(createdAt) && createdAt < startedAt) return;

  if (!remember(message.id)) return;

  if (busy) {
    log(`وصلت رسالة ${message.id} وأنا مشغول بمعالجة رسالة تانية — هتتجاهل.`);
    return;
  }

  busy = true;
  log(`رسالة جديدة ${message.id}: ${message.text.slice(0, 80)}`);

  try {
    const answer = await runCopilot(message.text);
    if (!answer) {
      log(`Copilot رجع فاضي للرسالة ${message.id} — مش هبعت رد.`);
    } else {
      const saved = await sendReply(message.id, answer);
      log(`اتبعت الرد ${saved && saved._id} على الرسالة ${message.id}.`);
    }
  } catch (error) {
    log(`خطأ في معالجة ${message.id}: ${error.message}`);
    // بنحاول نبلّغ رمضان إن حصلت مشكلة، بدل ما يفضل مستني رد.
    try {
      await sendReply(message.id, `حصل خطأ عندي وأنا بعدّي الرسالة على Copilot: ${error.message}`);
    } catch (secondError) {
      log(`وفشل حتى إرسال رسالة الخطأ: ${secondError.message}`);
    }
  } finally {
    busy = false;
  }
}

function scheduleReconnect() {
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 30000);
  log(`هحاول أعيد الاتصال بعد ${Math.round(delay / 1000)} ثانية.`);
  setTimeout(connect, delay);
}

function connect() {
  const url = `wss://ws-${PUSHER_CLUSTER}.pusher.com/app/${PUSHER_KEY}?protocol=7&client=node&version=1.0`;
  log(`باتصل بـ Pusher (${PUSHER_CLUSTER})...`);

  socket = new WebSocket(url);

  socket.addEventListener('message', async (event) => {
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return;
    }

    if (frame.event === 'pusher:connection_established') {
      const info = JSON.parse(frame.data);
      log(`اتصلت. socket_id = ${info.socket_id}`);
      try {
        const auth = await authorizeChannel(info.socket_id);
        socket.send(JSON.stringify({
          event: 'pusher:subscribe',
          data: { auth, channel: CHANNEL }
        }));
      } catch (error) {
        log(`فشل الاشتراك: ${error.message}`);
      }
      return;
    }

    // في القنوات الخاصة Pusher بيبعت pusher_internal:subscription_succeeded
    // مش pusher:subscription_succeeded، فبنقبل الاتنين.
    if (frame.event === 'pusher:subscription_succeeded' || frame.event === 'pusher_internal:subscription_succeeded') {
      reconnectDelay = 2000;
      log(`مشترك في ${CHANNEL} ومستني رسايل.`);
      return;
    }

    if (frame.event === 'pusher:subscription_error') {
      log(`السيرفر رفض الاشتراك: ${frame.data}`);
      return;
    }

    if (frame.event === EVENT_NAME) {
      let payload;
      try {
        payload = typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data;
      } catch {
        return;
      }
      // الحدث بيتبعت كمان لما رسالة تتعلّم مقروءة أو تتحذف، فبنتعامل مع "created" بس.
      if (payload && payload.type && payload.type !== 'created') return;
      await handleMessage(payload);
    }
  });

  socket.addEventListener('close', () => {
    log('الاتصال اتقفل.');
    scheduleReconnect();
  });

  socket.addEventListener('error', () => {
    log('خطأ في الاتصال بـ Pusher.');
  });
}

// إشارات الخروج: بنقفل الاتصال بهدوء عشان الترمينال يرجع زي ما كان.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log(`استلمت ${signal} — بخرج.`);
    try { socket && socket.close(); } catch { /* تجاهل */ }
    process.exit(0);
  });
}

log(`بدأت. الأمر: "${COPILOT_CMD}" · API: ${BRIDGE_API} · القناة: ${CHANNEL}`);
connect();
