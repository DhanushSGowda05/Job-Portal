import express from 'express'
import cors from 'cors'
import * as Sentry from "@sentry/node"
import { clerkMiddleware } from '@clerk/express'
import { clerkWebHooks } from './controllers/webhooks.js'
import companyRoutes from './routes/companyRoutes.js'
import jobRoutes from './routes/jobRoutes.js'
import userRoutes from './routes/userRoutes.js'

export const createApp = ({
  clerkAuthMiddleware = clerkMiddleware(),
  setupSentryErrorHandler = (app) => Sentry.setupExpressErrorHandler(app),
} = {}) => {
  const app = express()

  app.use(cors({
    origin: [
      "https://job-portal-two-alpha.vercel.app",
      "http://localhost:5173"   // local Docker/dev client
    ],
    credentials: true
  }))

  app.use('/webhooks', express.raw({ type: 'application/json' }))
  app.use(express.json())
  app.use(clerkAuthMiddleware)

  app.get('/', (req, res) => res.send("api working"))

  app.get("/debug-sentry", function mainHandler(req, res) {
    throw new Error("My first Sentry error!");
  });

  app.post("/webhooks", clerkWebHooks)

  app.use('/api/company', companyRoutes)
  app.use('/api/jobs', jobRoutes)
  app.use('/api/users', userRoutes)

  setupSentryErrorHandler(app)

  return app
}
