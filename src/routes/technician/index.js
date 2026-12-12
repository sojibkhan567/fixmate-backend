import { Router } from "express";
import { checkAuthenticatedUser, verifyRole } from "../../middleware/auth.js";
import { connectDB, servicesCollection } from "../../config/db.js";
import { sendSuccess } from "../../utils/apiResponse.js";

const technicianRouter = Router();

/**
 * Get authenticate services route
 * GET: /technician/my-services
 */
technicianRouter.get(
  "/my-services",
  checkAuthenticatedUser,
  async (req, res) => {
    try {
      if (req.user.role !== "technician") {
        return res.status(403).json({
          success: false,
          message: "Only technicians can access this resource",
        });
      }

      const services = await servicesCollection
        .find({
          technicianEmail: req.user.email,
        })
        .sort({ createdAt: -1 })
        .toArray();

      sendSuccess(res, services, "Technician services retrieved successfully");
    } catch (error) {
      console.error(error);

      res.status(500).json({
        success: false,
        message: "Failed to retrieve technician services",
      });
    }
  },
);

/**
 * POST /technician/services
 * Creates a service owned by the logged-in technician. It starts as "pending" and only becomes
 * visible to customers after an admin approves it.
 */
technicianRouter.post(
  "/",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      const data = req.body;

      const now = new Date();
      const db = await connectDB();
      const result = await db.collection("services").insertOne({
        ...data,
        technicianId: req.user.id,
        technicianName: req.user.name,
        technicianEmail: req.user.email,
        approvalStatus: "pending",
        createdAt: now,
        updatedAt: now,
      });

      res
        .status(201)
        .json({ _id: result.insertedId, approvalStatus: "pending" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

export default technicianRouter;
