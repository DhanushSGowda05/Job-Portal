import mongoose from 'mongoose'
import Company from '../models/Company.js'
import Job from '../models/Job.js'
import JobApplication from '../models/jobApplication.js'
import User from '../models/User.js'

const TEST_DATABASE_NAME = 'job-portal-test'
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1'])
const TEST_MODELS = [User, Company, Job, JobApplication]

export const validateTestMongoUri = (testUri, productionUri) => {
  if (typeof testUri !== 'string' || testUri.length === 0) {
    throw new Error('MONGODB_TEST_URI is required')
  }

  if (testUri !== testUri.trim() || testUri === productionUri) {
    throw new Error('MONGODB_TEST_URI must be a distinct, valid test URI')
  }

  let parsedUri
  try {
    parsedUri = new URL(testUri)
  } catch {
    throw new Error('MONGODB_TEST_URI must be a valid MongoDB URI')
  }

  if (parsedUri.protocol !== 'mongodb:' || !ALLOWED_HOSTS.has(parsedUri.hostname)) {
    throw new Error('MONGODB_TEST_URI must use localhost or 127.0.0.1')
  }

  if (parsedUri.hash || parsedUri.pathname !== `/${TEST_DATABASE_NAME}`) {
    throw new Error(`MONGODB_TEST_URI must target the ${TEST_DATABASE_NAME} database`)
  }

  return testUri
}

export const connectTestDatabase = async () => {
  const testUri = validateTestMongoUri(
    process.env.MONGODB_TEST_URI,
    process.env.MONGODB_URI,
  )

  return mongoose.connect(testUri)
}

export const clearTestCollections = async () => {
  await Promise.all(TEST_MODELS.map((model) => model.deleteMany({})))
}

export const cleanupTestDatabase = async () => mongoose.disconnect()
