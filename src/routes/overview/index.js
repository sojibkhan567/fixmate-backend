import { Router } from "express";
import { checkAuthenticatedUser, verifyRole } from "../../middleware/auth.js";
import { connectDB } from "../../config/db.js";

const overviewRouter = Router();

const STATUSES = [
  "requested",
  "accepted",
  "inprogress",
  "completed",
  "rejected",
  "cancelled",
];

/* ---------- helpers ---------- */

// The last n months, oldest first: [{ key: "2026-07", label: "Jul", start: Date }]
function lastMonths(n = 6) {
  const now = new Date();
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1 - i), 1),
    );
    return {
      key: d.toISOString().slice(0, 7),
      label: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
      start: d,
    };
  });
}

// { requested: 3, accepted: 1, ... } for the bookings matching `filter`
async function statusCounts(col, filter) {
  const grouped = await col
    .aggregate([
      { $match: filter },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ])
    .toArray();
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const g of grouped) if (g._id in out) out[g._id] = g.n;
  return out;
}

// Last 6 months → [{ label, value }]. value = sum of `valueExpr` ("$amount") or a count (1)
async function monthly(col, filter, dateField, valueExpr) {
  const months = lastMonths();
  const grouped = await col
    .aggregate([
      { $match: { ...filter, [dateField]: { $gte: months[0].start } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: `$${dateField}` } },
          value: { $sum: valueExpr },
        },
      },
    ])
    .toArray();
  const map = new Map(grouped.map((g) => [g._id, g.value]));
  return months.map((m) => ({ label: m.label, value: map.get(m.key) ?? 0 }));
}

const sumOf = async (col, filter, field = "$amount") => {
  const [r] = await col
    .aggregate([
      { $match: filter },
      { $group: { _id: null, total: { $sum: field } } },
    ])
    .toArray();
  return r?.total ?? 0;
};

const totalOf = (byStatus) =>
  Object.values(byStatus).reduce((a, b) => a + b, 0);

/* ---------- GET /api/overview/customer ---------- */
overviewRouter.get(
  "/customer",
  checkAuthenticatedUser,
  verifyRole(["customer"]),
  async (req, res) => {
    try {
      const db = await connectDB();
      const bookings = db.collection("bookings");
      const payments = db.collection("payments");
      const bf = { "customer.email": req.user.email };
      const pf = { customerEmail: req.user.email };

      const [byStatus, monthlySpend, recent, totalSpent, awaitingPayment] =
        await Promise.all([
          statusCounts(bookings, bf),
          monthly(payments, pf, "paidAt", "$amount"),
          bookings.find(bf).sort({ createdAt: -1 }).limit(5).toArray(),
          sumOf(payments, pf),
          bookings.countDocuments({
            ...bf,
            status: "completed",
            paymentStatus: "unpaid",
          }),
        ]);

      res.json({
        stats: {
          total: totalOf(byStatus),
          active: byStatus.requested + byStatus.accepted + byStatus.inprogress,
          completed: byStatus.completed,
          awaitingPayment,
          totalSpent,
        },
        byStatus,
        monthly: monthlySpend,
        recent,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

/* ---------- GET /api/overview/technician ---------- */
overviewRouter.get(
  "/technician",
  checkAuthenticatedUser,
  verifyRole(["technician"]),
  async (req, res) => {
    try {
      const db = await connectDB();
      const bookings = db.collection("bookings");
      const payments = db.collection("payments");
      const bf = { "technician.email": req.user.email };
      const pf = { technicianEmail: req.user.email };

      const [byStatus, monthlyEarnings, recent, earnings] = await Promise.all([
        statusCounts(bookings, bf),
        monthly(payments, pf, "paidAt", "$amount"),
        bookings.find(bf).sort({ createdAt: -1 }).limit(5).toArray(),
        sumOf(payments, pf),
      ]);

      res.json({
        stats: {
          total: totalOf(byStatus),
          newRequests: byStatus.requested,
          activeJobs: byStatus.accepted + byStatus.inprogress,
          completed: byStatus.completed,
          earnings,
        },
        byStatus,
        monthly: monthlyEarnings,
        recent,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

/* ---------- GET /api/overview/admin ---------- */
overviewRouter.get(
  "/admin",
  checkAuthenticatedUser,
  verifyRole(["admin"]),
  async (req, res) => {
    try {
      const db = await connectDB();
      const bookings = db.collection("bookings");
      const payments = db.collection("payments");
      const services = db.collection("services");
      const users = db.collection("user"); // Better Auth's default users collection

      const [
        byStatus,
        revenueMonthly,
        bookingsMonthly,
        revenue,
        servicesGrouped,
        userCount,
        technicianCount,
      ] = await Promise.all([
        statusCounts(bookings, {}),
        monthly(payments, {}, "paidAt", "$amount"),
        monthly(bookings, {}, "createdAt", 1),
        sumOf(payments, {}),
        services
          .aggregate([{ $group: { _id: "$approvalStatus", n: { $sum: 1 } } }])
          .toArray(),
        users.countDocuments({}),
        users.countDocuments({ role: "technician" }),
      ]);

      const servicesByApproval = { pending: 0, approved: 0, rejected: 0 };
      for (const g of servicesGrouped)
        if (g._id in servicesByApproval) servicesByApproval[g._id] = g.n;

      res.json({
        stats: {
          users: userCount,
          technicians: technicianCount,
          services: Object.values(servicesByApproval).reduce(
            (a, b) => a + b,
            0,
          ),
          pendingServices: servicesByApproval.pending,
          bookings: totalOf(byStatus),
          revenue,
        },
        byStatus,
        servicesByApproval,
        revenueMonthly,
        bookingsMonthly,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Something went wrong" });
    }
  },
);

export default overviewRouter;

/* Mount:  app.use("/overview", require("./routes/overview.routes")); */
