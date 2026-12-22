export default async ({ req, res, log, error }) => {
  try {
    if (req.path === "/health" || req.path === "/") {
      return res.json({
        success: true,
        application: "Trims Accessories Management",
        service: "Backend",
        status: "Running"
      });
    }

    return res.json(
      {
        success: false,
        message: "Endpoint not found"
      },
      404
    );
  } catch (err) {
    error(err.message);

    return res.json(
      {
        success: false,
        message: "Internal server error"
      },
      500
    );
  }
};
