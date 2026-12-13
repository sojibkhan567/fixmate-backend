import { Router } from "express";
import { checkAuthenticatedUser, verifyRole } from "../../middleware/auth.js";
import { connectDB, servicesCollection } from "../../config/db.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { ObjectId } from "mongodb";

const technicianRouter = Router();

/**
 * Get authenticate services route
 * GET: /technician/my-services
 */
// technicianRouter.get(
//   "/my-services",
//   checkAuthenticatedUser,
//   async (req, res) => {
//     try {
//       if (req.user.role !== "technician") {
//         return res.status(403).json({
//           success: false,
//           message: "Only technicians can access this resource",
//         });
//       }

//       const services = await servicesCollection
//         .find({
//           technicianEmail: req.user.email,
//         })
//         .sort({ createdAt: -1 })
//         .toArray();

//       sendSuccess(res, services, "Technician services retrieved successfully");
//     } catch (error) {
//       console.error(error);

//       res.status(500).json({
//         success: false,
//         message: "Failed to retrieve technician services",
//       });
//     }
//   },
// );

/** GET /technician/services → this technician's services, newest first */
technicianRouter.get(
  "/all",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      const db = await connectDB();
      const services = await db
        .collection("services")
        .find({ technicianEmail: req.user.email })
        .sort({ createdAt: -1 })
        .toArray();
      res.json(services);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

/** GET /api/technician/services/:id → one of this technician's services (for the edit form) */
technicianRouter.get(
  "/:id",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      if (!ObjectId.isValid(req.params.id))
        return res.status(404).json({ error: "Service not found" });
      const db = await connectDB();
      const service = await db.collection("services").findOne({
        _id: new ObjectId(req.params.id),
        technicianEmail: req.user.email,
      });
      if (!service) return res.status(404).json({ error: "Service not found" });
      res.json(service);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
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

/**
 * PUT /api/technician/services/:id
 * Edits one of the technician's own services. Any edit sends the service back to "pending"
 * so an admin reviews the changes (this also lets a rejected service be fixed and resubmitted).
 */
technicianRouter.put(
  "/:id",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      if (!ObjectId.isValid(req.params.id))
        return res.status(404).json({ error: "Service not found" });

      const data = req.body;

      const db = await connectDB();
      const result = await db.collection("services").updateOne(
        { _id: new ObjectId(req.params.id), technicianEmail: req.user.email },
        {
          $set: { ...data, approvalStatus: "pending", updatedAt: new Date() },
          $unset: { reviewedAt: "", reviewedBy: "" },
        },
      );
      if (result.matchedCount === 0)
        return res.status(404).json({ error: "Service not found" });

      res.json({ ok: true, approvalStatus: "pending" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

/**
 * PATCH /api/technician/services/:id/availability
 * Body: { isAvailable: boolean }. Opens / pauses new bookings for the service.
 * Does NOT change the approval status (only content edits do that).
 */
technicianRouter.patch(
  "/:id/availability",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      if (!ObjectId.isValid(req.params.id))
        return res.status(404).json({ error: "Service not found" });
      if (typeof req.body?.isAvailable !== "boolean")
        return res
          .status(400)
          .json({ error: "isAvailable must be true or false" });

      const db = await connectDB();
      const result = await db.collection("services").updateOne(
        { _id: new ObjectId(req.params.id), technicianEmail: req.user.email },
        {
          $set: { isAvailable: req.body.isAvailable, updatedAt: new Date() },
        },
      );
      if (result.matchedCount === 0)
        return res.status(404).json({ error: "Service not found" });

      res.json({ ok: true, isAvailable: req.body.isAvailable });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

/**
 * DELETE /api/technician/services/:id
 * Deletes one of the technician's own services. Refused (409) while the service still has an
 * unfinished booking, or a completed one that isn't paid yet. Past paid bookings keep their own
 * copy of the service details, so they are not affected.
 */
technicianRouter.delete(
  "/:id",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      if (!ObjectId.isValid(req.params.id))
        return res.status(404).json({ error: "Service not found" });

      const db = await connectDB();
      const service = await db
        .collection("services")
        .findOne(
          { _id: new ObjectId(req.params.id), technicianEmail: req.user.email },
          { projection: { _id: 1 } },
        );
      if (!service) return res.status(404).json({ error: "Service not found" });

      const openBooking = await db.collection("bookings").findOne(
        {
          serviceId: String(service._id),
          $or: [
            { status: { $in: ["requested", "accepted", "inprogress"] } },
            { status: "completed", paymentStatus: "unpaid" },
          ],
        },
        { projection: { _id: 1 } },
      );
      if (openBooking)
        return res.status(409).json({
          error:
            "This service has an open booking, so it can't be deleted yet. Pause it instead.",
        });

      await db.collection("services").deleteOne({ _id: service._id });
      res.json({ ok: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

export default technicianRouter;
