const express = require("express");
const {
  listCustomers,
  exportCustomers,
  getCustomerStats,
  getCustomerOrderHistory,
} = require("../controllers/customerController");

const ApiError = require("../utils/ApiError");

const router = express.Router();

// Restaurant-level isolation: a staff token only reads its own restaurant's
// customers. (requireAuth, mounted in app.js, has already set req.staff.)
router.param("restaurantId", (req, res, next, restaurantId) => {
  if (restaurantId !== req.staff?.restaurantId) {
    return next(new ApiError(403, "You do not have access to this restaurant"));
  }
  next();
});

router.get("/:restaurantId/export", exportCustomers);
router.get("/:restaurantId/stats", getCustomerStats);
router.get("/:restaurantId/:phone/orders", getCustomerOrderHistory);
router.get("/:restaurantId", listCustomers);

module.exports = router;
