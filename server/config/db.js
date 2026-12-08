import mongoose from "mongoose";

//connect function

const connectDB = async () => {
    mongoose.connection.on('connected', () => console.log('database connected'))

    const uri = process.env.MONGODB_URI;

    await mongoose.connect(uri, { dbName: 'test' });
}

export default connectDB