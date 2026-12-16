import mongoose from "mongoose";

// Employment a vendor is hiring for. Separate from Gig: a job is a role in
// the business, and people apply by sending a CV to the address on the post.
// A gig is one paid task with an in-app pitch, proof, and bounty.
const jobPostingSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      default: null,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },
    employmentType: {
      type: String,
      enum: ["full_time", "part_time", "contract", "internship"],
      required: true,
    },
    workMode: {
      type: String,
      enum: ["remote", "on-site", "hybrid"],
      default: "on-site",
    },
    location: {
      type: String,
      default: "Nigeria",
      trim: true,
    },
    salaryMinKobo: {
      type: Number,
      default: null,
    },
    salaryMaxKobo: {
      type: Number,
      default: null,
    },
    salaryPeriod: {
      type: String,
      enum: ["month", "year"],
      default: "month",
    },
    salaryNegotiable: {
      type: Boolean,
      default: false,
    },
    applicationEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    deadline: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["open", "closed"],
      default: "open",
      index: true,
    },
  },
  { timestamps: true },
);

jobPostingSchema.index({ vendorId: 1, createdAt: -1 });

export default mongoose.model("JobPosting", jobPostingSchema);
