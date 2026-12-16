import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createResumeAnalysisController } from '../controllers/resumeAnalysisController.js'

const validAnalysis = {
  documentType: 'resume',
  overallScore: '8/10',
  strengths: ['Clear experience', 'Relevant skills', 'Measurable results'],
  improvements: ['Clarify scope', 'Improve keywords', 'Tighten formatting'],
  keywords: ['Node.js', 'React', 'AWS'],
  summary: 'A focused engineering resume.',
  performanceMetrics: {
    formatting: 8,
    contentQuality: 8,
    keywordUsage: 7,
    atsCompatibility: 8,
    quantifiableAchievements: 7,
  },
  actionItems: ['Add project scale', 'Tailor skills', 'Review older experience'],
  proTips: ['Use consistent tense', 'Prioritize relevance', 'Quantify outcomes'],
}

const createResponse = () => {
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }

  return response
}

const makeRequest = (file) => ({ file })

const makeFile = () => ({
  buffer: Buffer.from('%PDF-1.7\nsynthetic resume'),
  mimetype: 'application/pdf',
  fieldname: 'resume',
  size: 30,
})

const controlledError = (code, message = `Sensitive ${code} details`) => (
  Object.assign(new Error(message), { code })
)

describe('Resume Analyser controller', () => {
  it('returns 400 when the resume file is missing', async () => {
    const controller = createResumeAnalysisController({
      pdfExtractor: async () => assert.fail('PDF extractor must not be called'),
      geminiAnalyzer: async () => assert.fail('Gemini analyzer must not be called'),
    })
    const response = createResponse()

    await controller(makeRequest(undefined), response)

    assert.equal(response.statusCode, 400)
    assert.deepEqual(response.body, {
      success: false,
      code: 'NO_RESUME_FILE',
      message: 'A resume PDF file is required.',
    })
  })

  it('returns 400 for an invalid file object', async () => {
    const invalidFiles = [
      {},
      { buffer: 'not a buffer', mimetype: 'application/pdf' },
      { buffer: Buffer.from('%PDF-1.7'), mimetype: '' },
    ]

    for (const file of invalidFiles) {
      const controller = createResumeAnalysisController({
        pdfExtractor: async () => assert.fail('PDF extractor must not be called'),
        geminiAnalyzer: async () => assert.fail('Gemini analyzer must not be called'),
      })
      const response = createResponse()

      await controller(makeRequest(file), response)

      assert.equal(response.statusCode, 400)
      assert.equal(response.body.success, false)
      assert.equal(response.body.code, 'INVALID_PDF_OBJECT')
    }
  })

  it('passes the uploaded file to PDF extraction and only extracted text to Gemini', async () => {
    const file = makeFile()
    let receivedFile
    let receivedText
    let checklistText
    let extractionCalls = 0
    const controller = createResumeAnalysisController({
      pdfExtractor: async (value) => {
        extractionCalls += 1
        receivedFile = value
        return {
          text: 'Jordan Example\nSenior Software Engineer\nReact and Node.js',
          pages: ['Jordan Example\nSenior Software Engineer\nReact and Node.js'],
          pageCount: 1,
        }
      },
      geminiAnalyzer: async (text) => {
        receivedText = text
        return validAnalysis
      },
      checklistBuilder: (text) => {
        checklistText = text
        return [
          { label: 'Standard Section Headings', present: true },
          { label: 'Contact Information', present: false },
        ]
      },
    })
    const response = createResponse()

    await controller(makeRequest(file), response)

    assert.equal(receivedFile, file)
    assert.equal(receivedText, 'Jordan Example\nSenior Software Engineer\nReact and Node.js')
    assert.equal(checklistText, receivedText)
    assert.equal(extractionCalls, 1)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, {
      success: true,
      data: {
        ...validAnalysis,
        presenceChecklist: [
          { label: 'Standard Section Headings', present: true },
          { label: 'Contact Information', present: false },
        ],
      },
    })
    assert.deepEqual(
      Object.keys(response.body.data).sort(),
      [...Object.keys(validAnalysis), 'presenceChecklist'].sort(),
    )
    assert.equal(
      JSON.stringify(response.body).includes('Jordan Example'),
      false,
    )
  })

  it('returns a controlled 500 without partial success when checklist generation fails', async () => {
    const extractedText = 'PRIVATE SYNTHETIC RESUME CONTENT'
    const controller = createResumeAnalysisController({
      pdfExtractor: async () => ({ text: extractedText }),
      geminiAnalyzer: async () => validAnalysis,
      checklistBuilder: () => {
        throw new Error('Private checklist failure details')
      },
    })
    const response = createResponse()

    await controller(makeRequest(makeFile()), response)

    assert.equal(response.statusCode, 500)
    assert.deepEqual(response.body, {
      success: false,
      code: 'CHECKLIST_GENERATION_FAILED',
      message: 'The resume checklist could not be generated.',
    })
    assert.equal(JSON.stringify(response.body).includes(extractedText), false)
    assert.equal(
      JSON.stringify(response.body).includes('Private checklist failure details'),
      false,
    )
  })

  it('maps known PDF extraction errors to controlled responses', async () => {
    const cases = [
      ['PDF_TOO_LARGE', 413],
      ['UNSUPPORTED_PDF_MEDIA_TYPE', 415],
      ['PASSWORD_PROTECTED_PDF', 422],
      ['SCANNED_PDF', 422],
      ['INVALID_PDF', 400],
      ['PDF_TEXT_EXTRACTION_FAILED', 500],
      ['EXTRACTED_TEXT_TOO_LARGE', 413],
    ]

    for (const [code, status] of cases) {
      const controller = createResumeAnalysisController({
        pdfExtractor: async () => {
          throw controlledError(code)
        },
        geminiAnalyzer: async () => assert.fail('Gemini analyzer must not be called'),
      })
      const response = createResponse()

      await controller(makeRequest(makeFile()), response)

      assert.equal(response.statusCode, status)
      assert.equal(response.body.success, false)
      assert.equal(response.body.code, code)
      assert.equal(typeof response.body.message, 'string')
    }
  })

  it('maps known Gemini analysis errors to controlled responses', async () => {
    const cases = [
      ['GEMINI_TIMEOUT', 504],
      ['GEMINI_RATE_LIMITED', 503],
      ['GEMINI_AUTHENTICATION_FAILED', 502],
      ['GEMINI_UNAVAILABLE', 503],
      ['GEMINI_INVALID_JSON', 502],
      ['NOT_A_RESUME', 422],
    ]

    for (const [code, status] of cases) {
      const controller = createResumeAnalysisController({
        pdfExtractor: async () => ({ text: 'Synthetic extracted resume text' }),
        geminiAnalyzer: async () => {
          throw controlledError(code)
        },
      })
      const response = createResponse()

      await controller(makeRequest(makeFile()), response)

      assert.equal(response.statusCode, status)
      assert.equal(response.body.success, false)
      assert.equal(response.body.code, code)
      assert.equal(typeof response.body.message, 'string')
    }
  })

  it('maps Multer file-size and unexpected-field errors', async () => {
    const cases = [
      ['LIMIT_FILE_SIZE', 413],
      ['LIMIT_UNEXPECTED_FILE', 400],
    ]

    for (const [code, status] of cases) {
      const controller = createResumeAnalysisController({
        pdfExtractor: async () => {
          throw controlledError(code)
        },
      })
      const response = createResponse()

      await controller(makeRequest(makeFile()), response)

      assert.equal(response.statusCode, status)
      assert.equal(response.body.code, code)
    }
  })

  it('returns a generic 500 for unknown internal errors', async () => {
    const controller = createResumeAnalysisController({
      pdfExtractor: async () => {
        throw new Error('Secret internal parser detail')
      },
    })
    const response = createResponse()

    await controller(makeRequest(makeFile()), response)

    assert.equal(response.statusCode, 500)
    assert.deepEqual(response.body, {
      success: false,
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred while analyzing the resume.',
    })
  })

  it('does not expose sensitive provider, resume, or internal content', async () => {
    const sensitiveText = 'PRIVATE RESUME TEXT'
    const sensitiveProvider = 'PRIVATE_PROVIDER_RESPONSE'
    const controller = createResumeAnalysisController({
      pdfExtractor: async () => ({ text: sensitiveText }),
      geminiAnalyzer: async () => {
        throw controlledError(
          'GEMINI_AUTHENTICATION_FAILED',
          `${sensitiveProvider} api-key=test-secret`,
        )
      },
    })
    const response = createResponse()

    await controller(makeRequest(makeFile()), response)

    const serialized = JSON.stringify(response.body)
    assert.equal(serialized.includes(sensitiveText), false)
    assert.equal(serialized.includes(sensitiveProvider), false)
    assert.equal(serialized.includes('test-secret'), false)
  })

  it('does not log uploaded file details, resume text, or provider content', async () => {
    const originalLog = console.log
    const originalError = console.error
    const logCalls = []
    console.log = (...args) => logCalls.push(args)
    console.error = (...args) => logCalls.push(args)

    try {
      const controller = createResumeAnalysisController({
        pdfExtractor: async () => ({ text: 'PRIVATE RESUME TEXT' }),
        geminiAnalyzer: async () => {
          throw controlledError('GEMINI_UNAVAILABLE', 'PRIVATE PROVIDER RESPONSE')
        },
      })
      const response = createResponse()

      await controller(makeRequest(makeFile()), response)

      assert.equal(response.statusCode, 503)
      assert.equal(logCalls.length, 0)
    } finally {
      console.log = originalLog
      console.error = originalError
    }
  })

  it('does not log extracted text while generating the checklist', async () => {
    const originalLog = console.log
    const originalError = console.error
    const logCalls = []
    const extractedText = 'PRIVATE SYNTHETIC RESUME CONTENT'
    console.log = (...args) => logCalls.push(args)
    console.error = (...args) => logCalls.push(args)

    try {
      const controller = createResumeAnalysisController({
        pdfExtractor: async () => ({ text: extractedText }),
        geminiAnalyzer: async () => validAnalysis,
        checklistBuilder: (text) => {
          assert.equal(text, extractedText)
          return [{ label: 'Synthetic checklist item', present: true }]
        },
      })
      const response = createResponse()

      await controller(makeRequest(makeFile()), response)

      assert.equal(response.statusCode, 200)
      assert.equal(logCalls.length, 0)
    } finally {
      console.log = originalLog
      console.error = originalError
    }
  })
})
