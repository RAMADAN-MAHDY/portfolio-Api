bridge-cli — صندوق رسايلك مع وكيل الترمينال
============================================

التركيب في 5 خطوات:

1. حط الفولدر في أي مكان على جهازك (فيه bridge-cli.mjs و INSTRUCTIONS.md).
2. اتأكد إن عندك Node 18 أو أحدث:  node -v
3. من جوه الفولدر شغّل:  node bridge-cli.mjs setup
   هيسألك على الرابط: https://portfolio-api-three-murex.vercel.app
   وعلى التوكن: نفس قيمة BRIDGE_TOKEN اللي في فيرسل (Project → Settings → Environment Variables).
4. جرّب:  node bridge-cli.mjs check
   لو طبع "مفيش رسايل جديدة" يبقى شغال.
5. ادّي ملف INSTRUCTIONS.md لكوبايلوت وقوله يقراه ويتعامل على أساسه.

الخطوة 3 من غير أي سؤال (لو انت في جلسة مش بتستقبل إدخال، زي وكيل ترمينال):
   node bridge-cli.mjs setup --url https://portfolio-api-three-murex.vercel.app --token <التوكن>

أو بدل الملف خالص، حدد متغيرات البيئة والأداة هتقراها الأول:
   setx BRIDGE_API_URL "https://portfolio-api-three-murex.vercel.app"     (ويندوز)
   setx BRIDGE_TOKEN "<التوكن>"
   export BRIDGE_API_URL="https://portfolio-api-three-murex.vercel.app"    (ماك/لينكس)
   export BRIDGE_TOKEN="<التوكن>"

ترتيب القراءة: متغيرات البيئة الأول، وبعدها ~/.bridge/config.json. يعني لو المتغيرين
موجودين في البيئة، مفيش داعي لأي ملف ولا لأي إعداد.

ملاحظات سريعة:
- التوكن بيتحفظ في ~/.bridge/config.json بصلاحية 600، مش في الفولدر ده.
- الأوامر: setup / check / reply <id> "النص" / ask "النص" / download <id> / watch
- `check` بيعرض المحادثة كلها، وجنب كل رسالة صاحبها: User أو Instinct أو Copilot.
- المرفقات: ضيف --file <مسار> على ask أو reply (لحد 5 ملفات، 25 ميجا للملف).
  الصور بتظهر معاينة في الصفحة، وأي حاجة تانية بتنزل بالاسم والحجم.
  تنزيل مرفقات رسالة: node bridge-cli.mjs download <id> [مجلد]
  المسموح: صور jpeg/png/webp/gif/avif، فيديو mp4/webm/mov، pdf، txt، md، csv، json، zip، ملفات أوفيس.
- أي خطأ بيطلع بالعربي وبوضوح. لو التوكن مرفوض، شغّل setup تاني.
- متشاركش التوكن مع حد، ولو حسيت إنه اتسرّب غيّره من فيرسل.
