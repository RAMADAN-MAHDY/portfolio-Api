import express from 'express';
import { addCategory, getCategories, updateCategory, deleteCategory } from '../controllers/categoryController.js';
import adminAuth from '../middleware/adminAuth.js';

const router = express.Router();

// القراءة عامة للموقع، وأي تعديل لازم باسورد الأدمن
router.post('/', adminAuth, addCategory);
router.get('/', getCategories);
router.put('/:id', adminAuth, updateCategory);
router.delete('/:id', adminAuth, deleteCategory);

export default router;
