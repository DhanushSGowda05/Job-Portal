import 'dotenv/config'
import './config/instrument.js'
import connectDB from './config/db.js'
import connectCloudinary from './config/cloudinary.js'
import { createApp } from './app.js'

await connectDB()
await connectCloudinary()

const app = createApp()

const PORT = process.env.PORT || 5000

app.listen(PORT,() => {
    console.log(`server is running on ${PORT}`)
})