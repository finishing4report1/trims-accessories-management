import { Client, TablesDB } from "node-appwrite";

// ============================================
// TRIMS & ACCESSORIES MANAGEMENT
// APPWRITE BACKEND
// ============================================

export default async (context) => {

  const { req, res, log, error } = context;

  try {

    // ========================================
    // 1. HEALTH CHECK
    // ========================================

    if (
      req.path === "/health" ||
      req.path === "/"
    ) {

      return res.json({

        success: true,

        application:
          "Trims Accessories Management",

        service:
          "Appwrite Backend",

        status:
          "Running"

      }, 200);

    }


    // ========================================
    // 2. RUNTIME CONFIGURATION CHECK
    // ========================================

    if (req.path === "/runtime-check") {

      const endpoint =
        process.env.APPWRITE_ENDPOINT;

      const project =
        process.env.APPWRITE_PROJECT_ID;

      const database =
        process.env.APPWRITE_DATABASE_ID;

      // Appwrite Function runtime credential
      const apiKey =
        req.headers["x-appwrite-key"];

      return res.json({

        success: true,

        message:
          "Runtime configuration checked",

        endpointConfigured:
          Boolean(endpoint),

        projectConfigured:
          Boolean(project),

        databaseConfigured:
          Boolean(database),

        runtimeKeyAvailable:
          Boolean(apiKey),

        databaseConnectionTested:
          false

      }, 200);

    }


    // ========================================
    // 3. DATABASE CONNECTION TEST
    // ========================================

    if (req.path === "/db-test") {

      // --------------------------------------
      // Read environment variables
      // --------------------------------------

      const endpoint =
        process.env.APPWRITE_ENDPOINT;

      const project =
        process.env.APPWRITE_PROJECT_ID;

      const database =
        process.env.APPWRITE_DATABASE_ID;

      // --------------------------------------
      // Read runtime API key
      // --------------------------------------

      const apiKey =
        req.headers["x-appwrite-key"];

      // --------------------------------------
      // Validate configuration
      // --------------------------------------

      if (
        !endpoint ||
        !project ||
        !database ||
        !apiKey
      ) {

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


      // =====================================
      // 4. CREATE APPWRITE CLIENT
      // =====================================

      const client = new Client()

        .setEndpoint(endpoint)

        .setProject(project)

        .setKey(apiKey);


      // =====================================
      // 5. INITIALIZE TABLESDB
      // =====================================

      const tablesDB =
        new TablesDB(client);


      // =====================================
      // 6. TEST DATABASE ACCESS
      // =====================================

      const result = await tablesDB.get({

        databaseId: database

      });


      // =====================================
      // 7. RETURN SUCCESS
      // =====================================

      return res.json({

        success: true,

        message:
          "Database connection successful",

        application:
          "Trims Accessories Management",

        databaseId:
          result.$id,

        databaseName:
          result.name,

        backendStatus:
          "Connected",

        timestamp:
          new Date().toISOString()

      }, 200);

    }


    // ========================================
    // 8. UNKNOWN ENDPOINT
    // ========================================

    return res.json({

      success: false,

      message:
        "Endpoint not found",

      availableEndpoints: [

        "/health",

        "/runtime-check",

        "/db-test"

      ]

    }, 404);


  } catch (err) {

    // ========================================
    // 9. ERROR HANDLING
    // ========================================

    // Log only the error category and status.
    // Never log API keys or authorization headers.

    error(
      `Backend error: ${err.code || "unknown"}`
    );

    return res.json({

      success: false,

      message:
        "Backend execution failed",

      errorType:
        err.code || "unknown",

      status:
        "Failed"

    }, 500);

  }

};
