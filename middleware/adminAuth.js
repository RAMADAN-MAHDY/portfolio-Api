import "dotenv/config";

/**
 * حماية راوتس الأدمن: بتتحقق من كلمة المرور من هيدر x-admin-password أو query param pass
 * وتقارنها بـ process.env.ADMIN_AI_PASS.
 * ملاحظة: لو المتغير مش متسجل على السيرفر بنرفض الطلب (بدل ما نقبل أي حد).
 */
const adminAuth = (req, res, next) => {
    const providedPassword = req.headers['x-admin-password'] || req.query.pass;
    const SECRET_ADMIN_PASS = process.env.ADMIN_AI_PASS;

    if (!SECRET_ADMIN_PASS) {
        console.error("ADMIN_AI_PASS is not configured on the server.");
        return res.status(500).json({
            success: false,
            message: "Admin password is not configured on the server."
        });
    }

    if (providedPassword === SECRET_ADMIN_PASS) {
        return next();
    }

    return res.status(401).json({
        success: false,
        message: "Authentication failed. Invalid admin password."
    });
};

export default adminAuth;
