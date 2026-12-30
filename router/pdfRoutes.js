import express from 'express';
import { addPdf, updatePdf, deletePdf, getPdfDetails, getAllPdfs, getPdfsByCategory, downloadPdf, directDownloadPdf } from '../controllers/pdfController.js';
import upload from '../middleware/uploadMiddleware.js';
import adminAuth from '../middleware/adminAuth.js';

const router = express.Router();

// إضافة ملف PDF جديد (يتطلب رفع ملف PDF، وصورة غلاف اختيارية) - أدمن فقط
router.post('/', adminAuth, upload.fields([{ name: 'pdfFile', maxCount: 1 }, { name: 'coverImage', maxCount: 1 }]), addPdf);

// تعديل بيانات ملف PDF موجود (يمكن رفع صورة غلاف جديدة) - أدمن فقط
router.put('/:id', adminAuth, upload.fields([{ name: 'coverImage', maxCount: 1 }]), updatePdf);

// حذف ملف PDF - أدمن فقط
router.delete('/:id', adminAuth, deletePdf);

// جلب تفاصيل ملف PDF
router.get('/:id', getPdfDetails);

// جلب جميع ملفات PDF مع دعم البحث والتصفية والتقسيم
router.get('/', getAllPdfs);

// جلب ملفات PDF حسب الفئة
router.get('/category/:categoryId', getPdfsByCategory);

// عرض ملف PDF (فتح في المتصفح)
router.get('/download/:id', downloadPdf);

// تحميل ملف PDF مباشرة
router.get('/direct-download/:id', directDownloadPdf);

export default router;
