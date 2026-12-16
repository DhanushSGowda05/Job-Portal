import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import express from 'express'
import request from 'supertest'
import {
  RESUME_ANALYSIS_MAX_FILE_BYTES,
  RESUME_ANALYSIS_MAX_FIELDS,
  RESUME_ANALYSIS_MAX_PARTS,
  resumeAnalysisUpload,
} from '../config/resumeAnalysisUpload.js'

const createUploadApp = () => {
  const app = express()

  app.post(
    '/upload',
    resumeAnalysisUpload.single('resume'),
    (req, res) => {
      res.status(200).json({
        hasFile: Boolean(req.file),
        hasBuffer: Buffer.isBuffer(req.file?.buffer),
        hasPath: Object.hasOwn(req.file ?? {}, 'path'),
        size: req.file?.size,
        fieldName: req.file?.fieldname,
        mimetype: req.file?.mimetype,
      })
    },
  )

  app.use((error, req, res, next) => {
    res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
      code: error.code,
      name: error.name,
    })
  })

  return app
}

describe('Resume Analyser in-memory upload middleware', () => {
  it('stores the resume only in a memory buffer', async () => {
    const app = createUploadApp()
    const resume = Buffer.from('%PDF-1.7\nsynthetic resume')

    const response = await request(app)
      .post('/upload')
      .attach('resume', resume, {
        filename: 'resume.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(response.status, 200)
    assert.equal(response.body.hasFile, true)
    assert.equal(response.body.hasBuffer, true)
    assert.equal(response.body.hasPath, false)
    assert.equal(response.body.size, resume.length)
    assert.equal(response.body.fieldName, 'resume')
    assert.equal(response.body.mimetype, 'application/pdf')
  })

  it('accepts the configured 10 MB file-size limit', () => {
    assert.equal(RESUME_ANALYSIS_MAX_FILE_BYTES, 10 * 1024 * 1024)
  })

  it('rejects files larger than 10 MB', async () => {
    const app = createUploadApp()
    const oversizedResume = Buffer.alloc(RESUME_ANALYSIS_MAX_FILE_BYTES + 1)

    const response = await request(app)
      .post('/upload')
      .attach('resume', oversizedResume, {
        filename: 'oversized.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(response.status, 413)
    assert.equal(response.body.code, 'LIMIT_FILE_SIZE')
  })

  it('rejects an unexpected multipart field', async () => {
    const app = createUploadApp()

    const response = await request(app)
      .post('/upload')
      .attach('document', Buffer.from('%PDF-1.7\nunexpected field'), {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'LIMIT_UNEXPECTED_FILE')
  })

  it('accepts only the resume field name', async () => {
    const app = createUploadApp()

    const expectedField = await request(app)
      .post('/upload')
      .attach('resume', Buffer.from('%PDF-1.7\nresume'), {
        filename: 'resume.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(expectedField.status, 200)
    assert.equal(expectedField.body.fieldName, 'resume')
  })

  it('configures the frontend multipart shape exactly', () => {
    assert.equal(RESUME_ANALYSIS_MAX_FILE_BYTES, 10 * 1024 * 1024)
    assert.equal(RESUME_ANALYSIS_MAX_FIELDS, 0)
    assert.equal(RESUME_ANALYSIS_MAX_PARTS, 1)
  })

  it('rejects duplicate resume files', async () => {
    const app = createUploadApp()
    const requestBuilder = request(app)
      .post('/upload')
      .attach('resume', Buffer.from('%PDF-1.7\nfirst resume'), {
        filename: 'first.pdf',
        contentType: 'application/pdf',
      })
      .attach('resume', Buffer.from('%PDF-1.7\nsecond resume'), {
        filename: 'second.pdf',
        contentType: 'application/pdf',
      })

    const response = await requestBuilder

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'LIMIT_FILE_COUNT')
  })

  it('rejects any text field', async () => {
    const app = createUploadApp()
    const response = await request(app)
      .post('/upload')
      .attach('resume', Buffer.from('%PDF-1.7\nresume'), {
        filename: 'resume.pdf',
        contentType: 'application/pdf',
      })
      .field('unexpected', 'value')

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'LIMIT_FIELD_COUNT')
  })
})
