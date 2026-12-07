import express from 'express';
import { getAuth } from '@clerk/express';
import { applyForJob, getUserData, getUserJobApllications, updateUserResume } from '../controllers/userController.js';
import upload from '../config/multer.js';

const router = express.Router();

const requireCandidateAuth = (req, res, next) => {
    const { userId } = getAuth(req);

    if (!userId) {
        return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    return next();
};

router.use(requireCandidateAuth);

//get user data
router.get('/user', getUserData);

//apply for job
router.post('/apply', applyForJob);

//get applied jobs data
router.get('/applications',getUserJobApllications)

//update user profile

router.post('/update-resume',upload.single('resume'),updateUserResume)

export default router;