import { Client, TablesDB } from "node-appwrite";

export default async ({ req, res, log, error, context }) => {
  try {
    if (req.path === "/health" || req.path === "/") {
      return res.json({
        success: true,
        application: "Trims Accessories Management",
        status: "Running"
      });
    }

    if (req.path === "/db-test") {
      const endpoint = process.env.APPWRITE_ENDPOINT;
      const project = process.env.APPWRITE_PROJECT_ID;
      const database = process.env.APPWRITE_DATABASE_ID;
      const apiKey = process.env.APPWRITE_FUNCTION_API_KEY;

      if (!endpoint || !project || !database || !apiKey) {
        return res.json({
          success: false,
          message: "Required backend configuration is missing",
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
    error(err.message);

    return res.json({
      success: false,
      message: "Database connection test failed",
      errorType: err.code || "unknown"
    }, 500);
  }
};
