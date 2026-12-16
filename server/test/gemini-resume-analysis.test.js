import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createGeminiResumeAnalysisService,
  GeminiResumeAnalysisError,
} from '../utils/geminiResumeAnalysisService.js'

const resumeText = `Jordan Example
Senior Software Engineer
jordan@example.test

Experienced software engineer with a background delivering reliable web services,
mentoring teams, and improving system performance across distributed applications.

Experience
Senior Engineer, Example Systems, 2021-2025
- Built customer-facing applications using JavaScript, Node.js, React, and MongoDB.
- Improved deployment reliability by 35 percent with automated tests and safer releases.
- Mentored five engineers and coordinated delivery across product and design teams.

Education
Bachelor of Science in Computer Science, Example University

Skills
JavaScript, Node.js, React, MongoDB, AWS, automated testing, system design.`

const validAnalysis = () => ({
  documentType: 'resume',
  overallScore: '8/10',
  strengths: ['Clear career progression', 'Relevant technical skills', 'Measurable impact'],
  improvements: ['Clarify project scope', 'Tailor keywords', 'Tighten older experience'],
  keywords: ['Node.js', 'React', 'AWS'],
  summary: 'A focused engineering resume with relevant experience and measurable impact.',
  performanceMetrics: {
    formatting: 8,
    contentQuality: 8,
    keywordUsage: 7,
    atsCompatibility: 8,
    quantifiableAchievements: 7,
  },
  actionItems: ['Add project scale', 'Align skills with target roles', 'Review older bullets'],
  proTips: ['Tailor the summary', 'Use consistent verb tense', 'Prioritize relevant skills'],
})

const createHarness = ({
  environment = { GEMINI_API_KEY: 'test-key' },
  response = { text: JSON.stringify(validAnalysis()) },
  providerError,
  timeoutMs,
} = {}) => {
  const requests = []
  const clientFactory = (apiKey) => {
    assert.equal(apiKey, environment.GEMINI_API_KEY)
    return {
      models: {
        generateContent: async (request) => {
          requests.push(request)
          if (providerError) {
            throw providerError
          }
          return response
        },
      },
    }
  }

  return {
    requests,
    analyze: createGeminiResumeAnalysisService({
      environment,
      clientFactory,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    }),
  }
}

const assertServiceError = async (promise, code, statusCode) => {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GeminiResumeAnalysisError)
    assert.equal(error.code, code)
    assert.equal(error.statusCode, statusCode)
    return true
  })
}

describe('Gemini resume analysis service', () => {
  it('returns a validated analysis using one consistent structured response schema', async () => {
    const environment = {
      GEMINI_API_KEY: 'test-key',
      GEMINI_MODEL: 'gemini-test-model',
    }
    const { analyze, requests } = createHarness({ environment })

    const result = await analyze(resumeText)

    assert.deepEqual(result, validAnalysis())
    assert.equal(requests.length, 1)
    assert.equal(requests[0].model, 'gemini-test-model')
    assert.equal(requests[0].config.responseJsonSchema.type, 'object')
    assert.equal(Object.hasOwn(requests[0].config.responseJsonSchema, 'anyOf'), false)
    assert.deepEqual(
      requests[0].config.responseJsonSchema.properties.documentType.enum,
      ['resume', 'not_resume'],
    )
    assert.ok(
      requests[0].config.responseJsonSchema.required.includes('documentType'),
    )
    assert.equal(requests[0].config.responseMimeType, 'application/json')
    assert.equal(
      Object.hasOwn(
        requests[0].config.responseJsonSchema.properties,
        'atsChecklist',
      ),
      false,
    )
    assert.equal(requests[0].config.httpOptions.timeout, 30_000)
    assert.deepEqual(
      requests[0].config.httpOptions.retryOptions,
      { attempts: 1 },
    )
    assert.equal(requests[0].config.automaticContinuation, false)
    assert.match(requests[0].config.systemInstruction, /untrusted data/)
    assert.match(requests[0].contents, /<resume_document>/)
  })

  it('uses the default model when GEMINI_MODEL is unset', async () => {
    const { analyze, requests } = createHarness()

    await analyze(resumeText)

    assert.equal(requests[0].model, 'gemini-3.5-flash-lite')
  })

  it('rejects a missing API key without creating a client', async () => {
    let clientCreated = false
    const analyze = createGeminiResumeAnalysisService({
      environment: {},
      clientFactory: () => {
        clientCreated = true
        throw new Error('must not create a client')
      },
    })

    await assertServiceError(
      analyze(resumeText),
      'GEMINI_API_KEY_MISSING',
      500,
    )
    assert.equal(clientCreated, false)
  })

  it('rejects invalid model configuration before calling the provider', async () => {
    const { analyze, requests } = createHarness({
      environment: {
        GEMINI_API_KEY: 'test-key',
        GEMINI_MODEL: 'not a model',
      },
    })

    await assertServiceError(analyze(resumeText), 'INVALID_GEMINI_MODEL', 500)
    assert.equal(requests.length, 0)
  })

  it('maps provider authentication failures without exposing provider messages', async () => {
    const { analyze } = createHarness({
      providerError: Object.assign(
        new Error('Sensitive test resume text and test-key'),
        { status: 401 },
      ),
    })

    await assert.rejects(analyze(resumeText), (error) => {
      assert.equal(error.code, 'GEMINI_AUTHENTICATION_FAILED')
      assert.equal(error.message.includes('Sensitive test resume text'), false)
      assert.equal(error.message.includes('test-key'), false)
      return true
    })
  })

  it('maps quota and rate-limit failures', async () => {
    const { analyze } = createHarness({
      providerError: Object.assign(new Error('quota exceeded'), { status: 429 }),
    })

    await assertServiceError(analyze(resumeText), 'GEMINI_RATE_LIMITED', 503)
  })

  it('maps provider timeouts and passes the configured timeout', async () => {
    const { analyze, requests } = createHarness({
      timeoutMs: 12_000,
      providerError: Object.assign(new Error('request timeout'), {
        name: 'TimeoutError',
      }),
    })

    await assertServiceError(analyze(resumeText), 'GEMINI_TIMEOUT', 504)
    assert.equal(requests[0].config.httpOptions.timeout, 12_000)
  })

  it('maps provider HTTP 408 to a timeout', async () => {
    const { analyze } = createHarness({
      providerError: Object.assign(new Error('request timeout'), { status: 408 }),
    })

    await assertServiceError(analyze(resumeText), 'GEMINI_TIMEOUT', 504)
  })

  it('maps upstream service failures', async () => {
    const { analyze } = createHarness({
      providerError: Object.assign(new Error('upstream failure'), { status: 503 }),
    })

    await assertServiceError(analyze(resumeText), 'GEMINI_UNAVAILABLE', 503)
  })

  it('maps invalid model responses from the provider', async () => {
    const { analyze } = createHarness({
      providerError: Object.assign(new Error('model not found'), { status: 404 }),
    })

    await assertServiceError(analyze(resumeText), 'INVALID_GEMINI_MODEL', 500)
  })

  it('rejects empty provider responses', async () => {
    const { analyze } = createHarness({ response: { text: '  ' } })

    await assertServiceError(analyze(resumeText), 'GEMINI_EMPTY_RESPONSE', 502)
  })

  it('rejects invalid JSON without including model output in the error', async () => {
    const { analyze } = createHarness({
      response: { text: '{"private":"Synthetic resume data' },
    })

    await assert.rejects(analyze(resumeText), (error) => {
      assert.equal(error.code, 'GEMINI_INVALID_JSON')
      assert.equal(error.message.includes('Synthetic resume data'), false)
      return true
    })
  })

  it('rejects missing fields, wrong types, and unexpected AI-generated fields', async () => {
    const missingField = validAnalysis()
    delete missingField.proTips
    const missingDocumentType = validAnalysis()
    delete missingDocumentType.documentType
    const unknownDocumentType = {
      ...validAnalysis(),
      documentType: 'unknown',
    }
    const wrongType = validAnalysis()
    wrongType.performanceMetrics.formatting = '8'
    const unexpectedField = { ...validAnalysis(), atsChecklist: ['generated'] }

    for (const analysis of [
      missingField,
      missingDocumentType,
      unknownDocumentType,
      wrongType,
      unexpectedField,
    ]) {
      const { analyze } = createHarness({
        response: { text: JSON.stringify(analysis) },
      })
      await assertServiceError(
        analyze(resumeText),
        'GEMINI_INVALID_RESPONSE',
        502,
      )
    }
  })

  it('converts the existing non-resume response into a controlled error', async () => {
    const { analyze } = createHarness({
      response: {
        text: JSON.stringify({
          documentType: 'not_resume',
          overallScore: '0/10',
          strengths: [],
          improvements: [],
          keywords: [],
          summary: '',
          performanceMetrics: {
            formatting: 0,
            contentQuality: 0,
            keywordUsage: 0,
            atsCompatibility: 0,
            quantifiableAchievements: 0,
          },
          actionItems: [],
          proTips: [],
        }),
      },
    })

    await assertServiceError(analyze(resumeText), 'NOT_A_RESUME', 422)
  })

  it('rejects not_resume responses with invalid defaults', async () => {
    const defaultResponse = {
      documentType: 'not_resume',
      overallScore: '0/10',
      strengths: [],
      improvements: [],
      keywords: [],
      summary: '',
      performanceMetrics: {
        formatting: 0,
        contentQuality: 0,
        keywordUsage: 0,
        atsCompatibility: 0,
        quantifiableAchievements: 0,
      },
      actionItems: [],
      proTips: [],
    }
    const invalidResponses = [
      { ...defaultResponse, overallScore: '1/10' },
      { ...defaultResponse, strengths: ['Unexpected strength'] },
      { ...defaultResponse, summary: 'Unexpected summary' },
      {
        ...defaultResponse,
        performanceMetrics: {
          ...defaultResponse.performanceMetrics,
          formatting: 1,
        },
      },
    ]

    for (const response of invalidResponses) {
      const { analyze } = createHarness({
        response: { text: JSON.stringify(response) },
      })
      await assertServiceError(
        analyze(resumeText),
        'GEMINI_INVALID_RESPONSE',
        502,
      )
    }
  })

  it('rejects non-string, empty, and oversized text before contacting Gemini', async () => {
    const { analyze, requests } = createHarness()

    await assertServiceError(analyze(null), 'INVALID_RESUME_TEXT', 400)
    await assertServiceError(analyze('  \n  '), 'EMPTY_RESUME_TEXT', 400)
    await assertServiceError(
      analyze('A'.repeat(50_001)),
      'RESUME_TEXT_TOO_LARGE',
      413,
    )
    assert.equal(requests.length, 0)
  })

  it('does not log resume text, API keys, or raw provider errors', async () => {
    const logged = []
    const originalConsole = {
      error: console.error,
      info: console.info,
      log: console.log,
      warn: console.warn,
    }
    console.error = (...values) => logged.push(values)
    console.info = (...values) => logged.push(values)
    console.log = (...values) => logged.push(values)
    console.warn = (...values) => logged.push(values)

    try {
      const { analyze } = createHarness({
        providerError: Object.assign(
          new Error(`${resumeText} test-key`),
          { status: 500 },
        ),
      })

      await assert.rejects(analyze(resumeText), (error) => {
        assert.equal(error.code, 'GEMINI_UNAVAILABLE')
        assert.equal(error.message.includes('Jordan Example'), false)
        assert.equal(error.message.includes('test-key'), false)
        return true
      })
      assert.deepEqual(logged, [])
    } finally {
      console.error = originalConsole.error
      console.info = originalConsole.info
      console.log = originalConsole.log
      console.warn = originalConsole.warn
    }
  })
})
