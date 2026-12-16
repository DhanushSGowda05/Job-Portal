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

export const createResumeAnalysisRateLimiter = ({
    windowMs = 15 * 60 * 1000,
    maxRequests = 5,
    redisClient,
    keyPrefix = 'resume-analysis',
} = {}) => {
    const luaScript = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
if current > tonumber(ARGV[2]) then
    local ttl = redis.call('PTTL', KEYS[1])
    if ttl < 0 then
        ttl = tonumber(ARGV[1])
    end
    return {0, ttl}
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
    ttl = tonumber(ARGV[1])
    redis.call('PEXPIRE', KEYS[1], ttl)
end
return {1, ttl}
`;

    return async (req, res, next) => {
        const { userId } = getAuth(req);

        if (!redisClient) {
            return res.status(503).json({
                success: false,
                code: 'RATE_LIMIT_SERVICE_UNAVAILABLE',
                message: 'Resume analysis is temporarily unavailable.',
            });
        }

        try {
            const result = await redisClient.eval(
                luaScript,
                1,
                `${keyPrefix}:${userId}`,
                String(windowMs),
                String(maxRequests),
            );
            const allowed = Number(result?.[0]) === 1;
            const ttlMs = Number(result?.[1]);
            const safeTtlMs = Number.isFinite(ttlMs) && ttlMs > 0
                ? ttlMs
                : windowMs;

            if (!allowed) {
                res.set('Retry-After', String(Math.max(1, Math.ceil(safeTtlMs / 1000))));
                return res.status(429).json({
                    success: false,
                    code: 'RESUME_ANALYSIS_RATE_LIMITED',
                    message: 'Too many resume analysis requests. Please try again later.',
                });
            }

            return next();
        } catch {
            return res.status(503).json({
                success: false,
                code: 'RATE_LIMIT_SERVICE_UNAVAILABLE',
                message: 'Resume analysis is temporarily unavailable.',
            });
        }
    };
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

    if (error?.code === 'LIMIT_FILE_COUNT') {
        return {
            status: 400,
            body: {
                success: false,
                code: 'LIMIT_FILE_COUNT',
                message: 'Only one resume file is allowed.',
            },
        };
    }

    if (error?.code === 'LIMIT_FIELD_COUNT') {
        return {
            status: 400,
            body: {
                success: false,
                code: 'LIMIT_FIELD_COUNT',
                message: 'Text fields are not supported.',
            },
        };
    }

    if (error?.code === 'LIMIT_PART_COUNT') {
        return {
            status: 400,
            body: {
                success: false,
                code: 'LIMIT_PART_COUNT',
                message: 'The multipart request exceeds the supported part limit.',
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
    resumeAnalysisRedisClient,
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
    const resumeAnalysisRateLimiter = createResumeAnalysisRateLimiter({
        redisClient: resumeAnalysisRedisClient,
    });

    router.post('/analyze-resume', resumeAnalysisRateLimiter, (req, res, next) => {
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