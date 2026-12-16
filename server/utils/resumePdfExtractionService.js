import {
  getDocument,
  OPS,
  PasswordResponses,
  VerbosityLevel,
} from 'pdfjs-dist/legacy/build/pdf.mjs'

export const RESUME_PDF_LIMITS = Object.freeze({
  maxFileBytes: 10 * 1024 * 1024,
  maxPages: 50,
  maxExtractedTextCharacters: 50_000,
  minMeaningfulCharacters: 100,
})

const PDF_HEADER = Buffer.from('%PDF-')
const STANDARD_FONT_DATA_URL = new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href
const CMAP_URL = new URL('../node_modules/pdfjs-dist/cmaps/', import.meta.url).href
const WASM_URL = new URL('../node_modules/pdfjs-dist/wasm/', import.meta.url).href

export class ResumePdfExtractionError extends Error {
  constructor(code, message, options = {}) {
    super(message, options)
    this.name = 'ResumePdfExtractionError'
    this.code = code
  }
}

const fail = (code, message, cause) => new ResumePdfExtractionError(
  code,
  message,
  cause ? { cause } : undefined,
)

const isPasswordError = (error) => error?.name === 'PasswordException'
  || error?.code === PasswordResponses.NEED_PASSWORD
  || error?.code === PasswordResponses.INCORRECT_PASSWORD

const hasPdfHeader = (bytes) => PDF_HEADER.every(
  (byte, index) => bytes[index] === byte,
)

const getPageText = async (pdfPage, pageNumber, maxCharacters) => {
  let content

  try {
    content = await pdfPage.getTextContent()
  } catch (error) {
    throw fail(
      'PDF_TEXT_EXTRACTION_FAILED',
      `Text could not be extracted from PDF page ${pageNumber}.`,
      error,
    )
  }

  const chunks = []
  let characterCount = 0

  for (const item of content.items) {
    if (typeof item.str !== 'string') {
      continue
    }

    const separator = item.hasEOL ? '\n' : ' '
    characterCount += item.str.length + separator.length

    if (characterCount > maxCharacters) {
      throw fail(
        'EXTRACTED_TEXT_TOO_LARGE',
        'Extracted resume text exceeds the supported size.',
      )
    }

    chunks.push(item.str, separator)
  }

  return chunks
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const countMeaningfulCharacters = (text) => [...text].filter(
  (character) => !/[\s\p{C}]/u.test(character),
).length

const hasRasterImages = async (pdfDocument) => {
  const imageOperators = new Set([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
  ])

  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
    const page = await pdfDocument.getPage(pageNumber)

    try {
      const operatorList = await page.getOperatorList()
      if (operatorList.fnArray.some((operator) => imageOperators.has(operator))) {
        return true
      }
    } finally {
      page.cleanup()
    }
  }

  return false
}

const createExtractor = (loadDocument) => async (
  file,
  limits = RESUME_PDF_LIMITS,
) => {
  if (!file || typeof file !== 'object' || !(file.buffer instanceof Uint8Array)) {
    throw fail('INVALID_PDF_INPUT', 'A PDF file buffer is required.')
  }

  const { buffer, mimetype } = file

  if (buffer.byteLength === 0) {
    throw fail('EMPTY_PDF_FILE', 'The uploaded PDF file is empty.')
  }

  if (buffer.byteLength > limits.maxFileBytes) {
    throw fail('PDF_TOO_LARGE', 'The PDF exceeds the maximum supported file size.')
  }

  const mediaType = typeof mimetype === 'string'
    ? mimetype.split(';', 1)[0].trim().toLowerCase()
    : ''

  if (mediaType !== 'application/pdf') {
    throw fail('UNSUPPORTED_PDF_MEDIA_TYPE', 'The uploaded file must have PDF media type.')
  }

  if (!hasPdfHeader(buffer)) {
    throw fail('INVALID_PDF_SIGNATURE', 'The uploaded file does not have a PDF signature.')
  }

  const data = new Uint8Array(buffer)
  let loadingTask

  try {
    loadingTask = loadDocument({
      data,
      isEvalSupported: false,
      standardFontDataUrl: STANDARD_FONT_DATA_URL,
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      wasmUrl: WASM_URL,
      verbosity: VerbosityLevel.ERRORS,
    })
  } catch (error) {
    throw normalizePdfError(error, false)
  }

  let pdfDocument
  let result
  let failure

  try {
    pdfDocument = await loadingTask.promise

    if (pdfDocument.numPages > limits.maxPages) {
      throw fail('PDF_PAGE_LIMIT_EXCEEDED', 'The PDF exceeds the maximum supported page count.')
    }

    const pages = []
    let extractedCharacterCount = 0

    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      let pdfPage

      try {
        pdfPage = await pdfDocument.getPage(pageNumber)
        const pageSeparatorLength = pages.length > 0 ? 2 : 0
        const remainingCharacters = limits.maxExtractedTextCharacters
          - extractedCharacterCount
          - pageSeparatorLength

        if (remainingCharacters < 0) {
          throw fail(
            'EXTRACTED_TEXT_TOO_LARGE',
            'Extracted resume text exceeds the supported size.',
          )
        }

        const pageText = await getPageText(pdfPage, pageNumber, remainingCharacters)
        extractedCharacterCount += pageText.length + pageSeparatorLength

        if (extractedCharacterCount > limits.maxExtractedTextCharacters) {
          throw fail(
            'EXTRACTED_TEXT_TOO_LARGE',
            'Extracted resume text exceeds the supported size.',
          )
        }

        pages.push(pageText)
      } catch (error) {
        if (error instanceof ResumePdfExtractionError) {
          throw error
        }

        throw fail(
          'PDF_TEXT_EXTRACTION_FAILED',
          `Text could not be extracted from PDF page ${pageNumber}.`,
          error,
        )
      } finally {
        pdfPage?.cleanup()
      }
    }

    const text = pages.join('\n\n')

    if (countMeaningfulCharacters(text) < limits.minMeaningfulCharacters) {
      // This heuristic only checks image operators for documents below the text threshold.
      const scanned = await hasRasterImages(pdfDocument)
      throw fail(
        scanned ? 'SCANNED_PDF' : 'NO_EXTRACTABLE_TEXT',
        scanned
          ? 'The PDF appears to contain scanned images. OCR is not available.'
          : 'No meaningful selectable text was found in the PDF.',
      )
    }

    result = {
      text,
      pages,
      pageCount: pdfDocument.numPages,
    }
  } catch (error) {
    failure = normalizePdfError(error, Boolean(pdfDocument))
  }

  try {
    await cleanupPdf(pdfDocument, loadingTask)
  } catch (error) {
    if (!failure) {
      failure = fail('PDF_CLEANUP_FAILED', 'PDF processing could not be completed safely.', error)
    }
  }

  if (failure) {
    throw failure
  }

  return result
}

const cleanupPdf = async (pdfDocument, loadingTask) => {
  if (pdfDocument) {
    await pdfDocument.destroy()
  } else {
    await loadingTask.destroy()
  }
}

const normalizePdfError = (error, documentLoaded) => {
  if (error instanceof ResumePdfExtractionError) {
    return error
  }

  if (isPasswordError(error)) {
    return fail(
      'PASSWORD_PROTECTED_PDF',
      'Password-protected PDFs are not supported.',
      error,
    )
  }

  return documentLoaded
    ? fail('PDF_TEXT_EXTRACTION_FAILED', 'PDF text could not be extracted.', error)
    : fail('INVALID_PDF', 'The PDF is malformed or cannot be read.', error)
}

export const extractResumePdf = createExtractor(getDocument)
export const createResumePdfExtractionService = createExtractor
