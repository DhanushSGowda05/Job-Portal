import { extractResumePdf } from '../utils/resumePdfExtractionService.js'
import { analyzeResumeWithGemini } from '../utils/geminiResumeAnalysisService.js'
import { buildResumePresenceChecklist } from '../utils/resumePresenceChecklistService.js'

const PDF_ERROR_RESPONSES = Object.freeze({
  INVALID_PDF_INPUT: [400, 'A PDF file is required.'],
  EMPTY_PDF_FILE: [400, 'The uploaded PDF file is empty.'],
  PDF_TOO_LARGE: [413, 'The PDF exceeds the maximum supported file size.'],
  UNSUPPORTED_PDF_MEDIA_TYPE: [415, 'The uploaded file must be a PDF.'],
  INVALID_PDF_SIGNATURE: [400, 'The uploaded file is not a valid PDF.'],
  PASSWORD_PROTECTED_PDF: [422, 'Password-protected PDFs are not supported.'],
  PDF_PAGE_LIMIT_EXCEEDED: [413, 'The PDF exceeds the maximum supported page count.'],
  EXTRACTED_TEXT_TOO_LARGE: [413, 'Extracted resume text exceeds the supported size.'],
  NO_EXTRACTABLE_TEXT: [422, 'No meaningful selectable text was found in the PDF.'],
  SCANNED_PDF: [422, 'The PDF appears to contain scanned images. OCR is not available.'],
  INVALID_PDF: [400, 'The PDF is malformed or cannot be read.'],
  PDF_TEXT_EXTRACTION_FAILED: [500, 'Resume text could not be extracted. Please try again.'],
  PDF_CLEANUP_FAILED: [500, 'PDF processing could not be completed safely.'],
})

const GEMINI_ERROR_RESPONSES = Object.freeze({
  INVALID_RESUME_TEXT: [400, 'Resume text must be provided as a string.'],
  RESUME_TEXT_TOO_LARGE: [413, 'Resume text exceeds the maximum supported length.'],
  EMPTY_RESUME_TEXT: [400, 'Resume text is empty or contains too little readable content.'],
  INVALID_GEMINI_MODEL: [500, 'Resume analysis is not configured correctly.'],
  GEMINI_API_KEY_MISSING: [500, 'Resume analysis is not configured.'],
  GEMINI_TIMEOUT: [504, 'Resume analysis timed out. Please try again.'],
  GEMINI_AUTHENTICATION_FAILED: [502, 'Resume analysis is not configured correctly.'],
  GEMINI_RATE_LIMITED: [503, 'Resume analysis is temporarily rate limited. Please try again later.'],
  GEMINI_UNAVAILABLE: [503, 'Resume analysis is temporarily unavailable. Please try again later.'],
  GEMINI_EMPTY_RESPONSE: [502, 'Resume analysis returned no usable response.'],
  GEMINI_INVALID_JSON: [502, 'Resume analysis returned invalid structured data.'],
  GEMINI_INVALID_RESPONSE: [502, 'Resume analysis returned unexpected data.'],
  NOT_A_RESUME: [422, 'This document does not appear to be a resume. Please provide a resume containing professional experience, education, and skills.'],
  CHECKLIST_GENERATION_FAILED: [500, 'The resume checklist could not be generated.'],
})

const MULTER_ERROR_RESPONSES = Object.freeze({
  LIMIT_FILE_SIZE: [413, 'The PDF exceeds the maximum supported file size.'],
  LIMIT_UNEXPECTED_FILE: [400, 'Unexpected multipart field.'],
})

const KNOWN_ERROR_RESPONSES = Object.freeze({
  NO_RESUME_FILE: [400, 'A resume PDF file is required.'],
  INVALID_PDF_OBJECT: [400, 'The uploaded resume must contain PDF data.'],
  ...PDF_ERROR_RESPONSES,
  ...GEMINI_ERROR_RESPONSES,
  ...MULTER_ERROR_RESPONSES,
})

const getControlledError = (error) => {
  const code = typeof error?.code === 'string' ? error.code : null

  if (code && KNOWN_ERROR_RESPONSES[code]) {
    const [status, message] = KNOWN_ERROR_RESPONSES[code]
    return { status, code, message }
  }

  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred while analyzing the resume.',
  }
}

export const createResumeAnalysisController = ({
  pdfExtractor = extractResumePdf,
  geminiAnalyzer = analyzeResumeWithGemini,
  checklistBuilder = buildResumePresenceChecklist,
} = {}) => async (req, res) => {
  const resumeFile = req?.file

  if (!resumeFile) {
    return res.status(400).json({
      success: false,
      code: 'NO_RESUME_FILE',
      message: 'A resume PDF file is required.',
    })
  }

  if (
    typeof resumeFile !== 'object'
    || !(resumeFile.buffer instanceof Uint8Array)
    || typeof resumeFile.mimetype !== 'string'
    || !resumeFile.mimetype.trim()
  ) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_PDF_OBJECT',
      message: 'The uploaded resume must contain PDF data.',
    })
  }

  try {
    const extraction = await pdfExtractor(resumeFile)

    if (
      !extraction
      || typeof extraction.text !== 'string'
      || !extraction.text.trim()
    ) {
      throw Object.assign(new Error('Invalid PDF extraction result'), {
        code: 'PDF_TEXT_EXTRACTION_FAILED',
      })
    }

    const analysis = await geminiAnalyzer(extraction.text)
    let presenceChecklist

    try {
      presenceChecklist = checklistBuilder(extraction.text)
      if (!Array.isArray(presenceChecklist)) {
        throw new Error('Invalid checklist result')
      }
    } catch {
      throw Object.assign(new Error('Checklist generation failed'), {
        code: 'CHECKLIST_GENERATION_FAILED',
      })
    }

    return res.status(200).json({
      success: true,
      data: {
        ...analysis,
        presenceChecklist,
      },
    })
  } catch (error) {
    const controlled = getControlledError(error)

    return res.status(controlled.status).json({
      success: false,
      code: controlled.code,
      message: controlled.message,
    })
  }
}

export default createResumeAnalysisController
