import { Client, TablesDB } from "node-appwrite";

export default async (context) => {

  const { req, res, log, error } = context;

  try {

    // =====================================
    // HEALTH CHECK
    // =====================================

    if (req.path === "/health" || req.path === "/") {

      return res.json({
        success: true,
        application: "Trims Accessories Management",
        service: "Backend",
        status: "Running"
      });

    }

    // =====================================
    // RUNTIME DIAGNOSTIC
    // =====================================

    if (req.path === "/runtime-check") {

      return res.json({

        success: true,

        endpointConfigured:
          Boolean(process.env.APPWRITE_ENDPOINT),

        projectConfigured:
          Boolean(process.env.APPWRITE_PROJECT_ID),

        databaseConfigured:
          Boolean(process.env.APPWRITE_DATABASE_ID),

        environmentKeyAvailable:
          Boolean(process.env.APPWRITE_FUNCTION_API_KEY),

        contextProperties:
          Object.keys(context),

        requestHeaderNames:
          Object.keys(req.headers || {})

      });

    }

    // =====================================
    // DATABASE CONNECTION TEST
    // =====================================

    if (req.path === "/db-test") {

      const endpoint =
        process.env.APPWRITE_ENDPOINT;

      const project =
        process.env.APPWRITE_PROJECT_ID;

      const database =
        process.env.APPWRITE_DATABASE_ID;

      const apiKey =
        process.env.APPWRITE_FUNCTION_API_KEY;

      if (!endpoint || !project || !database || !apiKey) {

        return res.json({

          success: false,

          message:
            "Required backend configuration is missing",

          endpointConfigured:
            Boolean(endpoint),

          projectConfigured:
            Boolean(project),

          databaseConfigured:
            Boolean(database),

          runtimeKeyAvailable:
            Boolean(apiKey)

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

        message:
          "Database connection successful",

        databaseId:
          result.$id,

        databaseName:
          result.name

      });

    }

    // =====================================
    // UNKNOWN ENDPOINT
    // =====================================

    return res.json({

      success: false,

      message: "Endpoint not found"

    }, 404);

  } catch (err) {

    error(err.message);

    return res.json({

      success: false,

      message:
        "Backend execution failed",

      errorType:
        err.code || "unknown"

    }, 500);

  }

};
