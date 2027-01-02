# Bridge API — صندوق الرسايل بين رمضان والوكيل (Copilot)

الـbridge ده مسار صغير جوه نفس الـAPI (`portfolio-Api`)، وظيفته إن الوكيل اللي شغال في التيرمنال
يبعت لرمضان رسالة أو سؤال، ورمضان يرد عليه من صفحة الأدمن. الرسالة بقت بتقبل مرفقات
(صور/فيديو/ملفات) على R2 — السيرفر بيوقّع رابط رفع/تنزيل بس، والملف بيتنقل مباشرة
بين العميل و R2 عشان سقف 4.5 ميجا بتاع Vercel ما يبقاش عقبة.

## العناصر

| الملف | الوظيفة |
| --- | --- |
| `schema/BridgeMessage.js` | شكل الرسالة في MongoDB + الـindexes |
| `middleware/bridgeAuth.js` | توكن الوكيل (`x-bridge-token`) + حد الطلبات (rate limit) |
| `controllers/bridgeController.js` | كل المنطق والتحقق من الطلبات |
| `router/bridgeRoutes.js` | تعريف المسارات وربطها بالـmiddleware |

## المتغيرات المطلوبة على السيرفر

| المتغير | الاستخدام |
| --- | --- |
| `BRIDGE_TOKEN` | التوكن اللي الوكيل بيبعته في هيدر `x-bridge-token` |
| `ADMIN_AI_PASS` | نفس باسورد الأدمن الموجود بالفعل، بيستخدم في مسارات الصفحة |
| `R2_BRIDGE_BUCKET` | اختياري: اسم باكِت منفصل للمرفقات. لو مش مسجّل، المرفقات بتتحفظ في باكِت المشروع تحت بادئة `switch/` |

لو `BRIDGE_TOKEN` مش مسجّل على السيرفر، كل مسارات الوكيل بترجع **500** برسالة
`توكن الـbridge غير مسجّل على السيرفر.` (مش بتفتح للكل).

## مسارات الوكيل (Copilot)

كلها محتاجة هيدر `x-bridge-token: <BRIDGE_TOKEN>`. من غير التوكن أو بتوكن غلط: **401**.

### 1) `POST /bridge/ask`

الوكيل بيبعت رسالة أو سؤال لرمضان.

```json
{ "text": "خلصت رفع الباك اند، محتاج أراجع الليمت؟", "replyTo": "اختياري: id الرسالة اللي بيرد عليها" }
```

- `201` → `{ "message": "تم حفظ الرسالة.", "bridgeMessage": { ... } }`
- `400` → نص فاضي، أو نص أطول من 20000 حرف، أو `replyTo` مش ObjectId صالح، أو **حقل غير معروف**
  (`حقل غير معروف: <اسم الحقل>`)
- `404` → `replyTo` بيشاور على رسالة مش موجودة

### 2) `GET /bridge/inbox?after=<ISO date>&limit=<1..50>&markSeen=true&reader=instinct|copilot&includeAgent=true`

بيرجّع رسايل رمضان للوكيل.

- من غير `after`: بيرجّع **آخر `limit` رسالة من رمضان بأي حالة** (`new`/`seen`/`answered`)،
  مش الـ`new` بس. السبب: أي قارئ جديد أو أداة ضاعت حالتها كانت بتشوف فاضي وتفتكر إن مفيش رسايل.
- بـ`after`: بيرجّع كل رسايل رمضان الأحدث من التاريخ ده (حتى اللي اتقرت)، عشان الوكيل يقدر يعيد بناء السياق.
- **الافتراضي `includeAgent=true`**: الـinbox بيرجّع المحادثة كلها (رسايل رمضان + رسايل الوكلاء)
  عشان أي أداة قديمة تشوف ردود Instinct/Copilot وما تفتكرهاش كلها من المستخدم.
  لو حد بعت `includeAgent=false` صريح، بيرجع رسايل رمضان بس (السلوك القديم).
- `reader` بيقول مين اللي بيقرا: `instinct` (الافتراضي لو مش مبعوت، عشان أي عميل قديم يفضل شغال) أو `copilot`.
  لما يجي مع `markSeen=true`، السيرفر بيضيف القارئ في `seenBy` بتاع الرسالة (من غير تكرار)،
  والصفحة بتعرض تحت كل رسالة «قرأها: Instinct» أو «قرأها: Copilot» أو الاتنين.
- الافتراضي `limit = 50` في الـinbox (أقصى قيمة 50).
- **تعليم المقروء مش تلقائي:** القراءة لوحدها ما بتغيّرش حالة أي رسالة. اللي بيعلّمها `seen`
  هو `markSeen=true` (أو `markSeen=1`) في الطلب. السبب: أكتر من قارئ بيقرا نفس الـinbox،
  ولما كل قراءة كانت بتعلّم مقروء، أول قارئ كان بيخفي الرسايل عن التاني.
- الترتيب دايماً من الأقدم للأحدث، والافتراضي `limit = 20` وأقصى قيمة 50.

```json
{ "message": "تم جلب الرسايل.", "count": 1, "markedSeen": false, "messages": [ { "_id": "...", "role": "me", "text": "...", "status": "new", "createdAt": "..." } ] }
```

`400` لو `after` مش تاريخ صالح أو `limit` مش رقم.

### 3) `POST /bridge/reply/:id`

الوكيل بيرد على رسالة رمضان. الرد بيتسجل كرسالة جديدة (`role: agent`) والأصل بيتحوّل `answered`.

```json
{ "text": "الرد هنا" }
```

- `201` → `{ "message": "تم حفظ الرد.", "bridgeMessage": { ... } }`
- `400` → `id` مش صالح، أو نص غلط، أو حقل غير معروف
- `404` → الرسالة الأصلية مش موجودة

## مسارات صفحة الأدمن

كلها محتاجة `x-admin-password: <ADMIN_AI_PASS>` (نفس حماية `/admin/ai-chat` وباقي مسارات الأدمن).
من غير الباسورد: **401**.

### 4) `GET /bridge/messages?page=1&limit=20&role=&status=`

ليستة مرقّمة (`page` + `limit`، أقصى `limit` = 50)، الأحدث الأول، مع `totalPages` و`totalMessages`.
`role` تبقى `me` أو `agent`، و`status` تبقى `new` أو `seen` أو `answered`، وأي قيمة غيرهم **400**.

### 5) `POST /bridge/messages`

رمضان يبعت رسالة للوكيل من الصفحة.

```json
{ "text": "ظبط الليمت وابدا", "replyTo": "اختياري" }
```

لو فيه `replyTo`، الرسالة الأصلية بتتحوّل `answered` (يعني السؤال اتجاوب).

### 6) `POST /bridge/messages/:id/seen`

تعليم رسالة الوكيل إن رمضان شافها. لو الرسالة `answered` بتفضل `answered` (مش بترجع `seen`).

### 7) `DELETE /bridge/messages/:id`

حذف رسالة واحدة (تنضيف رسايل تجريبية أو رسالة اتبعتت بالغلط).

- `200` → `{ "message": "تم حذف الرسالة.", "bridgeMessage": { ... } }`
- `400` → `id` مش ObjectId صالح
- `404` → الرسالة مش موجودة

الردود اللي كانت بتشاور على الرسالة دي **مش** بتتحذف، بس `replyTo` بتاعها بيتفضّى
عشان ما يبقاش فيه رابط ميت في الصفحة.


## التحديث اللحظي (Pusher)

الصفحة بتشترك في قناة **private** اسمها `private-bridge-admin` على كلاستر Pusher (`cluster`)،
والاشتراك بيعدي على مسار محمي بباسورد الأدمن:

### `POST /bridge/pusher/auth`

Pusher بينده المسار ده تلقائيًا وقت الاشتراك، والبادي بيرسل `socket_id` و`channel_name`.

- بيقبل **`x-admin-password`** (الصفحة) أو **`x-bridge-token`** (أي برنامج محلي معاه التوكن) → من غير أي منهم **401**
- `400` لو `socket_id` أو `channel_name` ناقص
- `403` لو القناة مش `private-bridge-admin`
- `200` → `{ "auth": "<key>:<signature>" }`

**شكل الحدث `bridge-update`:**

```json
{
  "type": "created",
  "role": "me",
  "source": "instinct",
  "id": "<message id>",
  "text": "نص الرسالة كامل",
  "createdAt": "2027-01-02T14:37:11.458Z",
  "attachments": []
}
```

`text` و`createdAt` و`attachments` موجودين في أحداث `created` بس (من رمضان أو من الوكيل)،
فأي مشترك بياخد الرسالة كاملة من الحدث نفسه من غير أي طلب زيادة. أحداث `deleted` و`deleted-all`
مالهاش نص (مفيش رسالة).

كل تغيير في رسايل الجسر (رسالة جديدة من رمضان، سؤال أو رد من الوكيل، حذف رسالة) بيبعت حدث
`bridge-update` على القناة دي، والصفحة بتعيد جلب الليستة فورًا. الإشعار بيتبعت بـ`await`
عشان على Vercel الـfunction بتتجمد بعد الرد وأي طلب مش مستني بيضيع قبل ما يوصل Pusher.

المتغيرات المستخدمة: `appId`، `key`، `secret`، `cluster` (نفس أسماء الشات القديم، والكود في
`pusher/bridgePusher.js` منفصل عن `pusher/Pusher.js` عشان الشات القديم ما يتلمسش).


## مصدر الرسالة (`source`)

كل رسالة ليها `source` بقيمتين: `instinct` (المساعد الأساسي) أو `copilot` (أداة الكوبايلوت).
الافتراضي `instinct`، فالرسايل القديمة وأي عميل مش بيبعت الحقل بيتقروا Instinct.
`POST /bridge/ask` و`POST /bridge/reply/:id` بيقبلوا `source` اختياري، و`POST /bridge/messages`
(الأدمن) بيقبلها كمان وافتراضيها `instinct`. أي قيمة تانية بترجع **400**
`source لازم تكون instinct أو copilot.` والصفحة بتعرض الاسم على حسب الحقل ده.

### 8) `DELETE /bridge/messages`

**حذف كل رسايل الجسر** (كل حاجة، مفيش استثناء). محتاج `x-admin-password` زي باقي مسارات الأدمن.

- `200` → `{ "message": "تم حذف كل الرسايل.", "deletedCount": 12 }`
- `401` من غير باسورد صح

بيستخدمه زرار «حذف الكل» في الصفحة، وبعده بيتبعت حدث `bridge-update` بالنوع `deleted-all`.

## المرفقات (صور / فيديو / ملفات)

السيرفر بيوقّع روابط بس؛ البايتات عمرها ما بتعدّي على الـfunction، فمفيش سقف 4.5 ميجا.

### 9) `POST /bridge/attachments/presign` (الوكيل) و `POST /bridge/attachments/admin-presign` (الصفحة)

```json
{ "name": "report.pdf", "size": 184320, "type": "application/pdf" }
```

- `200` → `{ "key": "switch/files/<uuid>-report.pdf", "uploadUrl": "https://...", "expiresIn": 3600 }`
- بعدها العميل بيعمل `PUT` على `uploadUrl` بنفس `Content-Type`، وبعد كده بيبعت `key` مع الرسالة.
- المجلد بيتحدد من النوع: `image/*` → `images/`، `video/*` → `videos/`، الباقي → `files/`.
- `400` → نوع غير مسموح، أو حجم أكبر من 25 ميجا، أو حقل غير معروف.

### 10) `GET /bridge/attachments/url?key=&name=` (الوكيل) و `GET /bridge/attachments/admin-url?key=&name=` (الصفحة)

- `200` → `{ "url": "https://...", "expiresIn": 3600 }` — رابط تنزيل موقّع، والاسم في `Content-Disposition`.
- `400` → المفتاح مش تابع للجسر أو شكله غير صالح.

### 11) `GET /bridge/messages/:id` (الوكيل)

رسالة واحدة كاملة بمرفقاتها — الأداة بتستخدمها في `download`.

- `200` → `{ "bridgeMessage": { ... } }` · `404` لو مش موجودة

### حدود المرفقات

| القاعدة | القيمة |
| --- | --- |
| أقصى عدد في الرسالة الواحدة | 5 |
| أقصى حجم للملف | 25 ميجا |
| الأنواع | صور `jpeg/png/webp/gif/avif`، فيديو `mp4/webm/quicktime`، `pdf, txt, md, csv, json, zip, doc/docx, xls/xlsx, ppt/pptx` |
| التحقق عند الإرسال | السيرفر بيعمل `HeadObject` على R2: الملف لازم يكون موجود وحجمه ونوعه مطابقين للمُعلن، وإلا **400** |
| المفتاح | لازم يبدأ ببادئة الجسر (`switch/` أو فاضي لو الباكِت منفصل) وبعده `images|files|videos/` واسم آمن — أي مفتاح تاني (مفاتيح الكتب مثلاً) بيترفض |

## شكل الرسالة

| الحقل | القيم |
| --- | --- |
| `role` | `me` (رمضان) أو `agent` (الوكيل) |
| `text` | نص، مطلوب، بعد `trim` مش فاضي، أقصى 20000 حرف |
| `status` | `new` أو `seen` أو `answered` |
| `seenBy` | مصفوفة من `instinct` و/أو `copilot` — مين قرأ الرسالة فعلاً (فاضية لو محدش قرأ) |
| `source` | `instinct` (الافتراضي) أو `copilot` — مين اللي بعت من ناحية الوكيل |
| `replyTo` | `ObjectId` للرسالة الأصلية أو `null` |
| `attachments` | مصفوفة `[{ key, name, size, type }]` — فاضية لو مفيش مرفقات |
| `createdAt` / `updatedAt` | من `timestamps` بتاع Mongoose |

## ملاحظات تشغيلية

- **التحقق صارم:** أي حقل مش في القائمة المسموحة بيترفض بـ400، مش بيتجاهل بصمت،
  عشان اسم حقل غلط (`txt` بدل `text`) يبان فورًا.
- **حد الطلبات:** 60 طلب في الدقيقة لكل IP على كل مسارات `/bridge` (حتى المحاولات الغلط).
  العداد في ذاكرة الـinstance، فده حد best-effort على Vercel (كل instance ليها ذاكرتها)،
  بيمنع أي حلقة مفتوحة، مش حماية ضد هجوم موزّع.
- **مقارنة التوكن** بوقت ثابت (`crypto.timingSafeEqual`) عشان ما يتسرّبش أي جزء منه من فرق زمن الرد.
- **حد حجم الـbody:** مسار `/bridge` بس بياخد `express.json({ limit: '1mb' })`، وباقي المسارات
  زي ما هي على الافتراضي (100kb).
- **الـindexes:** `{ createdAt: -1 }` للصفحة، و`{ role: 1, status: 1, createdAt: 1 }` لاستعلام الـinbox.
- كل الردود فيها `message` بالعربي، والأخطاء كلها متلفّة في `try/catch` وبترجع 500 برسالة مفهومة.

## أمثلة سريعة

```bash
# الوكيل يسأل
curl -X POST https://portfolio-api-three-murex.vercel.app/bridge/ask \
  -H "Content-Type: application/json" \
  -H "x-bridge-token: $BRIDGE_TOKEN" \
  -d '{"text":"تم رفع الباك اند، محتاج أراجع الليمت؟"}'

# الوكيل يقرأ ردود رمضان
curl "https://portfolio-api-three-murex.vercel.app/bridge/inbox?limit=20" \
  -H "x-bridge-token: $BRIDGE_TOKEN"

# الصفحة تجيب الرسايل
curl "https://portfolio-api-three-murex.vercel.app/bridge/messages?page=1&limit=20" \
  -H "x-admin-password: $ADMIN_AI_PASS"

# الوكيل يجهّز رابط رفع، يرفع الملف عليه، وبعدين يبعته مع الرسالة
curl -X POST https://portfolio-api-three-murex.vercel.app/bridge/attachments/presign \
  -H "Content-Type: application/json" -H "x-bridge-token: $BRIDGE_TOKEN" \
  -d '{"name":"shot.png","size":91234,"type":"image/png"}'
curl -X PUT "<uploadUrl من الرد>" -H "Content-Type: image/png" --data-binary @shot.png
curl -X POST https://portfolio-api-three-murex.vercel.app/bridge/ask \
  -H "Content-Type: application/json" -H "x-bridge-token: $BRIDGE_TOKEN" \
  -d '{"text":"دي صورة الشاشة","attachments":[{"key":"switch/images/...","name":"shot.png","size":91234,"type":"image/png"}]}'
```
