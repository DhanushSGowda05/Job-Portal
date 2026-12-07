import { Webhook } from 'svix';
import User from "../models/User.js"

// API controller to manage clerk user with database

export const clerkWebHooks = async (req, res) => {
    if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({
            success: false,
            message: 'Invalid webhook payload',
        })
    }

    const headers = {
        'svix-id': req.headers['svix-id'],
        'svix-timestamp': req.headers['svix-timestamp'],
        'svix-signature': req.headers['svix-signature'],
    }

    if (Object.values(headers).some((value) => typeof value !== 'string' || value.length === 0)) {
        return res.status(400).json({
            success: false,
            message: 'Missing webhook signature headers',
        })
    }

    const secret = process.env.CLERK_WEBHOOK_SECRET
    if (!secret) {
        return res.status(500).json({
            success: false,
            message: 'Webhook configuration error',
        })
    }

    let event
    try {
        event = new Webhook(secret).verify(req.body.toString('utf8'), headers)
    } catch {
        return res.status(401).json({
            success: false,
            message: 'Invalid webhook signature',
        })
    }

    try {
        const { data, type } = event

        switch (type) {
            case 'user.created':
                await User.create({
                    _id: data.id,
                    email: data.email_addresses[0].email_address,
                    name: data.first_name + ' ' + data.last_name,
                    image: data.image_url,
                    resume: '',
                })
                return res.status(200).json({})

            case 'user.updated':
                await User.findByIdAndUpdate(data.id, {
                    email: data.email_addresses[0].email_address,
                    name: data.first_name + ' ' + data.last_name,
                    image: data.image_url,
                })
                return res.status(200).json({})

            case 'user.deleted':
                await User.findByIdAndDelete(data.id)
                return res.status(200).json({})

            default:
                return res.status(200).json({ received: true, ignored: true })
        }
    } catch (error) {
        console.error('Clerk webhook processing failed:', error)
        return res.status(500).json({
            success: false,
            message: 'Webhook processing failed',
        })
    }
}