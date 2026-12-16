import 'dotenv/config'
import './config/instrument.js'
import mongoose from 'mongoose'
import connectDB from './config/db.js'
import connectCloudinary from './config/cloudinary.js'
import { createApp } from './app.js'
import { createRedisClient } from './config/redis.js'

await connectDB()
await connectCloudinary()

const redisClient = createRedisClient()
redisClient.on('error', () => {
  console.error('Redis connection error')
})
if (redisClient.status === 'wait') {
  await redisClient.connect().catch(() => {})
}

const app = createApp({ resumeAnalysisRedisClient: redisClient })

const PORT = process.env.PORT || 5000

const server = app.listen(PORT, () => {
  console.log(`server is running on ${PORT}`)
})

let shutdownStarted = false

const shutdown = async (signal) => {
  if (shutdownStarted) return
  shutdownStarted = true

  console.log(`Received ${signal}; shutting down`)

  const shutdownTimeout = setTimeout(() => {
    console.error('Graceful shutdown timed out; closing active HTTP connections')
    server.closeAllConnections()
  }, 10_000)

  try {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  } catch {
    console.error('Failed to close the HTTP server cleanly')
    process.exitCode = 1
  }

  try {
    await mongoose.disconnect()
  } catch {
    console.error('Failed to close the MongoDB connection cleanly')
    process.exitCode = 1
  }

  try {
    await redisClient.quit()
  } catch {
    redisClient.disconnect()
    console.error('Failed to close the Redis connection cleanly')
  } finally {
    clearTimeout(shutdownTimeout)
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))