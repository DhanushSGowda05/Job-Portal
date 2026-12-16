import express from 'express'
import cors from 'cors'
import * as Sentry from "@sentry/node"
import mongoose from 'mongoose'
import { clerkMiddleware } from '@clerk/express'
import { clerkWebHooks } from './controllers/webhooks.js'
import companyRoutes from './routes/companyRoutes.js'
import jobRoutes from './routes/jobRoutes.js'
import { createUserRoutes } from './routes/userRoutes.js'

export const createApp = ({
  clerkAuthMiddleware = clerkMiddleware(),
  setupSentryErrorHandler = (app) => Sentry.setupExpressErrorHandler(app),
  resumeAnalysisPdfExtractor,
  resumeAnalysisGeminiAnalyzer,
  resumeAnalysisChecklistBuilder,
  resumeAnalysisRedisClient,
} = {}) => {
  const app = express()
  const clientOrigin = process.env.CLIENT_ORIGIN
    ? new URL(process.env.CLIENT_ORIGIN)
    : null

  if (clientOrigin && !['http:', 'https:'].includes(clientOrigin.protocol)) {
    throw new Error('CLIENT_ORIGIN must use http or https')
  }

  app.use(cors({
    origin: [
      "https://job-portal-two-alpha.vercel.app",
      "http://localhost:5173",
      ...(clientOrigin ? [clientOrigin.origin] : []),
    ],
    credentials: true
  }))

  app.use('/webhooks', express.raw({ type: 'application/json' }))
  app.use(express.json())

  app.get('/health', (req, res) => {
    const databaseReady = mongoose.connection.readyState === 1
    res.status(databaseReady ? 200 : 503).json({
      status: databaseReady ? 'ok' : 'unavailable',
    })
  })

  app.use(clerkAuthMiddleware)

  app.get('/', (req, res) => res.send("api working"))

  app.get("/debug-sentry", function mainHandler(req, res) {
    throw new Error("My first Sentry error!");
  });

  app.post("/webhooks", clerkWebHooks)

  app.use('/api/company', companyRoutes)
  app.use('/api/jobs', jobRoutes)
  app.use('/api/users', createUserRoutes({
    resumeAnalysisPdfExtractor,
    resumeAnalysisGeminiAnalyzer,
    resumeAnalysisChecklistBuilder,
    resumeAnalysisRedisClient,
  }))

  setupSentryErrorHandler(app)

  return app
}
