import Redis from 'ioredis'

export const createRedisClient = ({
  redisUrl = process.env.REDIS_URL,
  lazyConnect = true,
} = {}) => {
  if (redisUrl) {
    return new Redis(redisUrl, { lazyConnect })
  }

  return new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: Number(process.env.REDIS_PORT || 6379),
    lazyConnect,
  })
}
