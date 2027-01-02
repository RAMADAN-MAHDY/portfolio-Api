# Bridge API — صندوق الرسايل بين رمضان والوكيل (Copilot)

الـbridge ده مسار صغير جوه نفس الـAPI (`portfolio-Api`)، وظيفته إن الوكيل اللي شغال في التيرمنال
يبعت لرمضان رسالة أو سؤال، ورمضان يرد عليه من صفحة الأدمن. مفيش ملفات ولا صور في المرحلة دي،
نص بس، وحقل `attachments` محجوز في الـschema للمرحلة الجاية.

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

### 2) `GET /bridge/inbox?after=<ISO date>&limit=<1..50>`

بيرجّع رسايل رمضان الجديدة للوكيل.

- من غير `after`: بيرجّع الرسايل اللي `status = new` بس، **وبيعلّمها `seen`** بعد ما يرجّعها،
  عشان الاستدعاء اللي بعده ما يرجّعش نفس الرسايل.
- بـ`after`: بيرجّع كل رسايل رمضان الأحدث من التاريخ ده (حتى اللي اتقرت)، عشان الوكيل يقدر يعيد بناء السياق.
- الترتيب دايماً من الأقدم للأحدث، والافتراضي `limit = 20` وأقصى قيمة 50.

```json
{ "message": "تم جلب الرسايل.", "count": 1, "messages": [ { "_id": "...", "role": "me", "text": "...", "status": "seen", "createdAt": "..." } ] }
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

- محتاج `x-admin-password` زي باقي مسارات الأدمن → من غيره **401**
- `400` لو `socket_id` أو `channel_name` ناقص
- `403` لو القناة مش `private-bridge-admin`
- `200` → `{ "auth": "<key>:<signature>" }`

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

## شكل الرسالة

| الحقل | القيم |
| --- | --- |
| `role` | `me` (رمضان) أو `agent` (الوكيل) |
| `text` | نص، مطلوب، بعد `trim` مش فاضي، أقصى 20000 حرف |
| `status` | `new` أو `seen` أو `answered` |
| `source` | `instinct` (الافتراضي) أو `copilot` — مين اللي بعت من ناحية الوكيل |
| `replyTo` | `ObjectId` للرسالة الأصلية أو `null` |
| `attachments` | مصفوفة فاضية دلوقتي، محجوزة للمرفقات |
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
```
