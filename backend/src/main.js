import { Client, TablesDB } from "node-appwrite";

export default async ({ req, res, error }) => {
  try {
    // Health check
    if (req.path === "/" || req.path === "/health") {
      return res.json({
        success: true,
        application: "Trims Accessories Management",
        status: "Running"
      });
    }

    // Runtime configuration check
    if (req.path === "/runtime-check") {
      return res.json({
        success: true,
        endpointConfigured: Boolean(
          process.env.APPWRITE_ENDPOINT
        ),
        projectConfigured: Boolean(
          process.env.APPWRITE_PROJECT_ID
        ),
        databaseConfigured: Boolean(
          process.env.APPWRITE_DATABASE_ID
        ),
        runtimeKeyAvailable: Boolean(
          req.headers["x-appwrite-key"]
        )
      });
    }

    // Database connection test
    if (req.path === "/db-test") {
      const endpoint = process.env.APPWRITE_ENDPOINT;
      const project = process.env.APPWRITE_PROJECT_ID;
      const database = process.env.APPWRITE_DATABASE_ID;
      const apiKey = req.headers["x-appwrite-key"];

      if (!endpoint || !project || !database || !apiKey) {
        return res.json({
          success: false,
          message: "Backend configuration is missing",
          endpointConfigured: Boolean(endpoint),
          projectConfigured: Boolean(project),
          databaseConfigured: Boolean(database),
          runtimeKeyAvailable: Boolean(apiKey)
        }, 500);
      }

      const client = new Client()
        .setEndpoint(endpoint)
        .setProject(project)
        .setKey(apiKey);

      const tablesDB = new TablesDB(client);

      const result = await tablesDB.get({
        databaseId: database
      });

      return res.json({
        success: true,
        message: "Database connection successful",
        databaseId: result.$id,
        databaseName: result.name
      });
    }

    return res.json({
      success: false,
      message: "Endpoint not found"
    }, 404);

  } catch (err) {
    error(`Backend error code: ${err.code || "unknown"}`);

    return res.json({
      success: false,
      message: "Backend execution failed",
      errorType: err.code || "unknown"
    }, 500);
  }
};
