import Company from "../models/Company.js";
import bcrypt from "bcryptjs";
import { v2 as cloudinary } from 'cloudinary';
import generateToken from "../utils/generateToken.js";
import Job from "../models/Job.js";
import JobApplication from "../models/jobApplication.js";
import mongoose from "mongoose";
import { unlink } from "node:fs/promises";

// Register a new company

export const registerCompany = async (req, res) => {
    const imageFile = req.file;

    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password || !imageFile) {
            return res.status(400).json({ success: false, message: "All fields are required" });
        }

        const companyExists = await Company.findOne({ email: email });

        if (companyExists) {
            return res.status(400).json({ success: false, message: "Company already registered" });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const imageUpload = await cloudinary.uploader.upload(imageFile.path
        );

        const company = await Company.create({
            name,
            email,
            password: hashedPassword,
            image: imageUpload.secure_url
        })

        res.json({
            success: true, message: "Company registered successfully",
            company:
            {
                _id: company._id,
                name: company.name,
                email: company.email,
                image: company.image
            },
            token: generateToken(company._id)
        });

    } catch (error) {
        return res.status(500).json({ success: false, message: "Internal server error", error: error.message });
    } finally {
        if (imageFile?.path) {
            try {
                await unlink(imageFile.path);
            } catch (cleanupError) {
                if (cleanupError.code !== 'ENOENT') {
                    console.error('Failed to remove temporary company image file', cleanupError);
                }
            }
        }
    }
}

//company login
export const loginCompany = async (req, res) => {

    
    try {
        const { email, password } = req.body;
        const company = await Company.findOne({ email: email });

        if (!company) {
            return res.status(401).json({ success: false, message: "Invalid email or password" });
        }

        if (await bcrypt.compare(password, company.password)) {
            res.json({
                success: true, message: "Login successful",
                company:
                {
                    _id: company._id,
                    name: company.name,
                    email: company.email,
                    image: company.image
                },
                token: generateToken(company._id)
            })
        }
        else {
            return res.status(401).json({ success: false, message: "Invalid email or password" });
        }

    }
    catch (error) {
        return res.status(500).json({ success: false, message: "Internal server error", error: error.message });
    }}
    // Get company data

    export const getCompanyData = async (req, res) => {
       
        try {
            const company=req.company
            res.json({ success: true, company  });  
        } catch (error) {
            res.json({ success: false, message: "Internal server error", error: error.message });
        }

    }

    // post a new job

    export const postJob = async (req, res) => {
        const { title, description, location,category, salary ,level} = req.body;
        
        const companyId = req.company._id;
        
        try {
            
            const newJob = new Job({
                companyId,
                title,
                description,
                location,
                salary,
                level,
                category,
                date: Date.now(),
            })

            await newJob.save();

            res.json({ success: true, message: "Job posted successfully", job: newJob });
        } catch (error) {
            
            return res.status(500).json({ success: false, message: "Internal server error", error: error.message });
        }
    }

    //Get company job Aplicants

    export const getJobApplicants = async (req, res) => {
        try {
            const companyId = req.company._id;
            //find job applications for user
            const applications = await JobApplication.find({ companyId })
            .populate('userId','name image resume')
            .populate('jobId','title location category salary level ')
            .exec();

            return res.json({ success: true, applications });
        } catch (error) {
            res.json({ success: false, message: "Internal server error", error: error.message });
        }
    }

    //get company posted jobs

    export const getPostedJobs = async (req, res) => {
        try {
            const companyId = req.company._id;
            const jobs = await Job.find({ companyId: companyId });
            
            //to do adding no of applicants info in data
            const jobsData = await Promise.all(jobs.map(async (job) => {
                const applicantsCount = await JobApplication.find({ jobId: job._id });
                return {...job.toObject(), applicantsCount: applicantsCount.length };
            }))

            res.json({ success: true, jobsData });
        } catch (error) {
            res.json({ success: false, message: error.message });   
        }
    }

    //change job application status
    export const changeApplicationStatus = async (req, res) => {
        try {
            const {id,status}=req.body

            if (!mongoose.Types.ObjectId.isValid(id)) {
                return res.status(400).json({ success: false, message: "Invalid application ID" });
            }

            if (!["Pending", "Accepted", "Rejected"].includes(status)) {
                return res.status(400).json({ success: false, message: "Invalid application status" });
            }

            const application = await JobApplication.findOneAndUpdate(
                { _id: id, companyId: req.company._id },
                { status },
                { new: true }
            );

            if (!application) {
                return res.status(404).json({ success: false, message: "Application not found" });
            }

            return res.json({ success: true, message: "Application status updated successfully" });
        } catch (error) {
            res.json({ success: false, message: "Internal server error", error: error.message });
        }
    }

    //change job visibility
    export const changeJobVisibility = async (req, res) => {
        try {
            const {id}=req.body

            const companyId = req.company._id;

            if (!mongoose.Types.ObjectId.isValid(id)) {
                return res.status(400).json({ success: false, message: "Invalid job ID" });
            }

            const job = await Job.findOne({ _id: id, companyId });
            if (!job) {
                return res.status(404).json({ success: false, message: "Job not found" });
            }

            job.visible = !job.visible;
            await job.save();

            return res.json({ success: true, message: "Job visibility changed successfully", job });
        } catch (error) {
            res.json({ success: false, message: "Internal server error", error: error.message });
        }
    }