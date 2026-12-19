import express from 'express';
import { registerUser, loginUser, getMe, googleAuth, googleCallback, googleMobileAuth } from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.post('/register', registerUser);
router.post('/login', loginUser);
router.post('/google/mobile', googleMobileAuth);
router.get('/google', googleAuth);
router.get('/google/callback', googleCallback);
router.get('/me', protect, getMe);

export default router;
