import multer from 'multer'

export const RESUME_ANALYSIS_MAX_FILE_BYTES = 10 * 1024 * 1024
export const RESUME_ANALYSIS_MAX_FILES = 1
export const RESUME_ANALYSIS_MAX_FIELDS = 0
export const RESUME_ANALYSIS_MAX_PARTS = 1

export const resumeAnalysisUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: RESUME_ANALYSIS_MAX_FILE_BYTES,
    files: RESUME_ANALYSIS_MAX_FILES,
    fields: RESUME_ANALYSIS_MAX_FIELDS,
    parts: RESUME_ANALYSIS_MAX_PARTS,
  },
})

export default resumeAnalysisUpload
