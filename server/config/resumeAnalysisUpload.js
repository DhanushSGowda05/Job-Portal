import multer from 'multer'

export const RESUME_ANALYSIS_MAX_FILE_BYTES = 10 * 1024 * 1024

export const resumeAnalysisUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: RESUME_ANALYSIS_MAX_FILE_BYTES,
  },
})

export default resumeAnalysisUpload
