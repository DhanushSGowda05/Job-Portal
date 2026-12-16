import express from 'express';
import { getAuth } from '@clerk/express';
import { applyForJob, getUserData, getUserJobApllications, updateUserResume } from '../controllers/userController.js';
import upload from '../config/multer.js';
import { resumeAnalysisUpload } from '../config/resumeAnalysisUpload.js';
import { createResumeAnalysisController } from '../controllers/resumeAnalysisController.js';

export const requireCandidateAuth = (req, res, next) => {
    const { userId } = getAuth(req);

    if (!userId) {
        return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    return next();
};

const getMulterErrorResponse = (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE') {
        return {
            status: 413,
            body: {
                success: false,
                code: 'LIMIT_FILE_SIZE',
                message: 'The PDF exceeds the maximum supported file size.',
            },
        };
    }

    if (error?.code === 'LIMIT_UNEXPECTED_FILE') {
        return {
            status: 400,
            body: {
                success: false,
                code: 'LIMIT_UNEXPECTED_FILE',
                message: 'Unexpected multipart field.',
            },
        };
    }

    if (error?.name === 'MulterError') {
        return {
            status: 400,
            body: {
                success: false,
                code: 'MULTIPART_ERROR',
                message: 'The uploaded multipart request is invalid.',
            },
        };
    }

    return {
        status: 500,
        body: {
            success: false,
            code: 'UPLOAD_PROCESSING_ERROR',
            message: 'The uploaded file could not be processed.',
        },
    };
};

export const createUserRoutes = ({
    resumeAnalysisPdfExtractor,
    resumeAnalysisGeminiAnalyzer,
    resumeAnalysisChecklistBuilder,
} = {}) => {
    const router = express.Router();

    router.use(requireCandidateAuth);

    //get user data
    router.get('/user', getUserData);

    //apply for job
    router.post('/apply', applyForJob);

    //get applied jobs data
    router.get('/applications',getUserJobApllications)

    //update user profile
    router.post('/update-resume',upload.single('resume'),updateUserResume)

    const analyzeResume = createResumeAnalysisController({
        ...(resumeAnalysisPdfExtractor ? { pdfExtractor: resumeAnalysisPdfExtractor } : {}),
        ...(resumeAnalysisGeminiAnalyzer ? { geminiAnalyzer: resumeAnalysisGeminiAnalyzer } : {}),
        ...(resumeAnalysisChecklistBuilder ? { checklistBuilder: resumeAnalysisChecklistBuilder } : {}),
    });

    router.post('/analyze-resume', (req, res, next) => {
        resumeAnalysisUpload.single('resume')(req, res, (error) => {
            if (!error) {
                return analyzeResume(req, res, next);
            }

            const controlled = getMulterErrorResponse(error);
            return res.status(controlled.status).json(controlled.body);
        });
    });

    return router;
};

export default createUserRoutes();