import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createResumePdfExtractionService,
  extractResumePdf,
  RESUME_PDF_LIMITS,
  ResumePdfExtractionError,
} from '../utils/resumePdfExtractionService.js'
import { createSyntheticPdf } from '../test-support/syntheticPdf.js'

const makeUpload = (buffer, mimetype = 'application/pdf') => ({ buffer, mimetype })

const longResumeLines = [
  'Candidate: Jordan Example | Senior Software Engineer | jordan@example.test',
  'Experienced engineer delivering reliable web services, mentoring teams, and improving system performance.',
  'Built customer-facing applications with JavaScript, Node.js, React, databases, and cloud infrastructure.',
  'Improved deployment reliability by 35 percent through automated testing and safer release practices.',
]

const createTextPage = (lines = longResumeLines) => ({ lines })

const assertExtractionError = async (file, expectedCode, limits) => {
  await assert.rejects(
    extractResumePdf(file, limits),
    (error) => {
      assert.ok(error instanceof ResumePdfExtractionError)
      assert.equal(error.code, expectedCode)
      assert.equal(error.message.includes('Candidate: Jordan Example'), false)
      return true
    },
  )
}

describe('extractResumePdf', () => {
  it('extracts readable text from a single-column PDF', async () => {
    const pdf = createSyntheticPdf([createTextPage()])
    const result = await extractResumePdf(makeUpload(new Uint8Array(pdf)))

    assert.equal(result.pageCount, 1)
    assert.equal(result.pages.length, 1)
    assert.match(result.pages[0], /Jordan Example/)
    assert.match(result.text, /automated testing/)
  })

  it('preserves both columns in PDF content-stream order', async () => {
    const pdf = createSyntheticPdf([{
      columns: [
        [
          'LEFT COLUMN: engineering leadership and distributed systems.',
          'LEFT COLUMN: mentoring, planning, and architecture ownership.',
        ],
        [
          'RIGHT COLUMN: backend APIs, databases, and cloud operations.',
          'RIGHT COLUMN: observability, testing, and production reliability.',
        ],
      ],
    }])
    const result = await extractResumePdf(makeUpload(pdf))

    assert.match(result.text, /LEFT COLUMN: engineering/)
    assert.match(result.text, /RIGHT COLUMN: backend/)
    assert.ok(
      result.text.indexOf('LEFT COLUMN: engineering')
        < result.text.indexOf('RIGHT COLUMN: backend'),
    )
  })

  it('returns page text separately and joins it with explicit page spacing', async () => {
    const pdf = createSyntheticPdf([
      createTextPage(['PAGE ONE: ' + longResumeLines[0], ...longResumeLines.slice(1)]),
      createTextPage(['PAGE TWO: ' + longResumeLines[0], ...longResumeLines.slice(1)]),
    ])
    const result = await extractResumePdf(makeUpload(pdf))

    assert.equal(result.pageCount, 2)
    assert.equal(result.pages.length, 2)
    assert.match(result.pages[0], /PAGE ONE/)
    assert.match(result.pages[1], /PAGE TWO/)
    assert.match(result.text, /PAGE ONE[\s\S]*\n\nPAGE TWO/)
  })

  it('distinguishes empty text PDFs from image-only scanned PDFs', async () => {
    await assertExtractionError(
      makeUpload(createSyntheticPdf([{ lines: [] }])),
      'NO_EXTRACTABLE_TEXT',
    )
    await assertExtractionError(
      makeUpload(createSyntheticPdf([{ imageOnly: true }])),
      'SCANNED_PDF',
    )
  })

  it('rejects nearly empty text extraction', async () => {
    await assertExtractionError(
      makeUpload(createSyntheticPdf([{ lines: ['Brief note with too little text.'] }])),
      'NO_EXTRACTABLE_TEXT',
    )
  })

  it('rejects a zero-byte upload', async () => {
    await assertExtractionError(makeUpload(Buffer.alloc(0)), 'EMPTY_PDF_FILE')
  })

  it('accepts a PDF header at byte zero and rejects a prefixed signature', async () => {
    const pdf = createSyntheticPdf([createTextPage()])
    const result = await extractResumePdf(makeUpload(pdf))

    assert.match(result.text, /Jordan Example/)
    await assertExtractionError(
      makeUpload(Buffer.concat([Buffer.from('arbitrary prefix'), pdf])),
      'INVALID_PDF_SIGNATURE',
    )
  })

  it('rejects a non-PDF media type and a missing PDF signature', async () => {
    const pdf = createSyntheticPdf([createTextPage()])
    await assertExtractionError(makeUpload(pdf, 'application/octet-stream'), 'UNSUPPORTED_PDF_MEDIA_TYPE')
    await assertExtractionError(
      makeUpload(Buffer.from('not a PDF')),
      'INVALID_PDF_SIGNATURE',
    )
  })

  it('does not classify a partially scanned PDF when text exceeds the heuristic threshold', async () => {
    const pdf = createSyntheticPdf([
      createTextPage(),
      { imageOnly: true },
    ])
    const result = await extractResumePdf(makeUpload(pdf))

    assert.equal(result.pageCount, 2)
    assert.match(result.pages[0], /Jordan Example/)
    assert.equal(result.pages[1], '')
  })

  it('rejects an oversized PDF before parsing it', async () => {
    const oversizedPdf = Buffer.alloc(RESUME_PDF_LIMITS.maxFileBytes + 1)
    oversizedPdf.write('%PDF-1.7')
    await assertExtractionError(makeUpload(oversizedPdf), 'PDF_TOO_LARGE')
  })

  it('rejects malformed PDFs with a safe controlled error', async () => {
    await assertExtractionError(
      makeUpload(Buffer.from('%PDF-1.7\nThis is not a valid PDF structure')),
      'INVALID_PDF',
    )
  })

  it('rejects password-protected PDFs without requesting or logging the password', async () => {
    const pdf = createSyntheticPdf([createTextPage()], { passwordProtected: true })
    await assertExtractionError(makeUpload(pdf), 'PASSWORD_PROTECTED_PDF')
  })

  it('enforces the configured page limit before extracting page text', async () => {
    const pdf = createSyntheticPdf(
      Array.from({ length: RESUME_PDF_LIMITS.maxPages + 1 }, () => createTextPage()),
    )
    await assertExtractionError(
      makeUpload(pdf),
      'PDF_PAGE_LIMIT_EXCEEDED',
    )
  })

  it('enforces the extracted-text cap while reading a page', async () => {
    const pdf = createSyntheticPdf([{
      lines: Array.from(
        { length: 10 },
        (_, index) => `Resume detail ${index}: ${'relevant experience '.repeat(5)}`,
      ),
    }])
    await assertExtractionError(
      makeUpload(pdf),
      'EXTRACTED_TEXT_TOO_LARGE',
      { ...RESUME_PDF_LIMITS, maxExtractedTextCharacters: 200 },
    )
  })

  it('maps a page text-extraction failure to a controlled error and closes the document', async () => {
    let documentDestroyed = false
    const failingExtractor = createResumePdfExtractionService(() => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getTextContent: async () => {
            throw new Error('synthetic parser failure')
          },
          cleanup() {},
        }),
        destroy: async () => {
          documentDestroyed = true
        },
      }),
      destroy: async () => {},
    }))
    const pdf = createSyntheticPdf([createTextPage()])

    await assert.rejects(
      failingExtractor(makeUpload(pdf)),
      (error) => {
        assert.ok(error instanceof ResumePdfExtractionError)
        assert.equal(error.code, 'PDF_TEXT_EXTRACTION_FAILED')
        assert.equal(error.message.includes('Candidate: Jordan Example'), false)
        return true
      },
    )
    assert.equal(documentDestroyed, true)
  })
})
