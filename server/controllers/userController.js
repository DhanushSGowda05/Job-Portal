import Job from '../models/Job.js';
import JobApplication from '../models/jobApplication.js';
import User from '../models/User.js'
import {v2 as cloudinary} from 'cloudinary';
import mongoose from 'mongoose';
import { unlink } from 'node:fs/promises';

//Get user data
export const getUserData = async (req, res) => {
        
    const userId = req.auth.userId;
    try {
        
        const user = await User.findById(userId).select("-password");
        if(!user){
            return res.status(404).json({ success: false, message: "User not found" });
        }
        res.json({ success: true, user });
    }
    catch (error) { 
        res.json({ success: false, message: "Internal server error", error: error.message });
    }
}

//apply for job
export const applyForJob = async (req, res) => {
    const {jobId} =req.body;

    const userId = req.auth.userId;

    try {
        if (!mongoose.Types.ObjectId.isValid(jobId)) {
            return res.status(400).json({ success: false, message: "Invalid job ID" });
        }

        const jobData=await Job.findById(jobId);
        if(!jobData || !jobData.visible){
            return res.status(404).json({ success: false, message: "Job not found" });
        }

        const isAlreadyApplied = await JobApplication.find({ jobId, userId });
        if(isAlreadyApplied.length>0){
            return res.status(400).json({ success: false, message: "User has already applied for this job" });
        }

        await JobApplication.create({
            companyId:jobData.companyId,
            userId,
            jobId,
            date:Date.now()
        });

        return res.json({ success: true, message: "Job application submitted successfully" });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Internal server error", error: error.message });
    }
}

//get user applied jobs
export const getUserJobApllications = async (req, res) => {
    try {
        const userId = req.auth.userId;

        const applications = await JobApplication.find({ userId })
        .populate('companyId','name email image')
        .populate('jobId','title description location category salary level date')
        .exec();

        if (applications.length===0){
            return res.status(404).json({ success: false, message: "No job applications found" });
        }
        
        return res.json({ success: true, applications  });
    } catch (error) {
        res.json({ success: false, message: "Internal server error", error: error.message });
    }
}

//update user profile
export const updateUserResume = async (req, res) => {
    const resumeFile = req.file;
    let responseStatus = 200;
    let responseBody;

    try {
        const userId = req.auth.userId;

        const userData= await User.findById(userId);

        if (!userData) {
            responseStatus = 404;
            responseBody = { success: false, message: "User not found" };
        } else {
            if(resumeFile){
                const resumeUpload= await cloudinary.uploader.upload(resumeFile.path);
                userData.resume=resumeUpload.secure_url;
            }

            await userData.save();

            responseBody = {
                success: true,
                message: "User resume updated successfully",
                resume: userData.resume,
            };
        }

    } catch (error) {
        responseStatus = 500;
        responseBody = {
            success: false,
            message: "Internal server error",
            error: error.message,
        };
    } finally {
        if (resumeFile?.path) {
            try {
                await unlink(resumeFile.path);
            } catch (cleanupError) {
                if (cleanupError.code !== 'ENOENT') {
                    console.error('Failed to remove temporary resume file', cleanupError);
                }
            }
        }
    }

    return res.status(responseStatus).json(responseBody);
}