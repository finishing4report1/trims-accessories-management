import {
  Client,
  TablesDB,
  Account,
  Users,
  ID,
  Query
} from "node-appwrite";

/*
==================================================
TRIMS & ACCESSORIES MANAGEMENT
APPWRITE CLOUD BACKEND

Database:
trims_accessories_db

Tables:
purchase_orders
po_sizes
po_items
edit_history

Endpoints:
GET  /health
GET  /runtime-check
GET  /db-test

GET  /purchase-orders
POST /purchase-orders
PUT  /purchase-orders/:id

==================================================
*/

const DATABASE =
  process.env.APPWRITE_DATABASE_ID;

const TABLES = {
  orders: "purchase_orders",
  sizes: "po_sizes",
  items: "po_items",
  history: "edit_history",
  movements: "item_movements",
  movementDetails: "movement_details",
  recovery: "password_recovery_requests"
};

/*
==================================================
GENERAL HELPERS
==================================================
*/

function respond(res, status, data) {
  return res.json(data, status);
}

function clean(value) {
  return String(value ?? "").trim();
}

function normalize(value) {
  return clean(value)
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function validQuantity(value) {
  return (
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 1000000000
  );
}

function validMovementQuantity(value) {
  return Number.isSafeInteger(value) && Math.abs(value) <= 1000000000;
}

function validDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(
    value + "T00:00:00.000Z"
  );

  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function toDateTime(date) {
  return date + "T00:00:00.000Z";
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function getBody(req) {
  if (
    req.bodyJson &&
    typeof req.bodyJson === "object" &&
    !Array.isArray(req.bodyJson)
  ) {
    return req.bodyJson;
  }

  if (typeof req.bodyText === "string") {
    try {
      const parsed = JSON.parse(req.bodyText);

      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        return parsed;
      }
    } catch {
      // Invalid JSON handled below.
    }
  }

  throw httpError(
    400,
    "A valid JSON request body is required."
  );
}

/*
==================================================
APPWRITE CLIENT
==================================================
*/

function createAdminClient(req) {

  const endpoint =
    process.env.APPWRITE_ENDPOINT;

  const project =
    process.env.APPWRITE_PROJECT_ID;

  const apiKey =
    process.env.APPWRITE_API_KEY;

  if (
    !endpoint ||
    !project ||
    !DATABASE ||
    !apiKey
  ) {
    throw httpError(
      500,
      "Backend configuration is incomplete."
    );
  }

  return new Client()
    .setEndpoint(endpoint)
    .setProject(project)
    .setKey(apiKey);
}

/*
==================================================
AUTHENTICATE USER

A valid Appwrite user JWT is required.

Never trust a role or user ID supplied
inside the JSON request body.
==================================================
*/

async function authenticate(req, allowedRoles) {

  const authorization =
    req.headers["authorization"] || "";

const jwt = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : req.headers["x-appwrite-user-jwt"];

  if (!jwt) {
    throw httpError(
      401,
      "Authentication required. Execute this function using an authenticated Appwrite user session."
    );
  }

  const client = new Client()
    .setEndpoint(
      process.env.APPWRITE_ENDPOINT
    )
    .setProject(
      process.env.APPWRITE_PROJECT_ID
    )
    .setJWT(jwt);

  const account = new Account(client);

  let user;

  try {
    user = await account.get();
  } catch {
    throw httpError(
      401,
      "Invalid or expired authentication."
    );
  }

  const labels = Array.isArray(user.labels)
    ? user.labels
    : [];

  let role = "pending";

  if (labels.includes("admin")) {
    role = "admin";
  } else if (labels.includes("reporter")) {
    role = "reporter";
  } else if (labels.includes("viewer")) {
    role = "viewer";
  }

  if (!allowedRoles.includes(role)) {
    throw httpError(
      403,
      "You do not have permission for this operation."
    );
  }

  return {
    id: user.$id,
    name: user.name,
    email: user.email,
    role
  };
}

/*
==================================================
DATABASE HELPERS
==================================================
*/

function dbClient(req) {
  return new TablesDB(
    createAdminClient(req)
  );
}

async function listAllRows(db, tableId, queries = []) {

  const rows = [];
  let cursor = null;

  do {

    const q = [
      ...queries,
      Query.limit(100)
    ];

    if (cursor) {
      q.push(Query.cursorAfter(cursor));
    }

    const result = await db.listRows({
      databaseId: DATABASE,
      tableId,
      queries: q
    });

    rows.push(...result.rows);

    if (result.rows.length < 100) {
      break;
    }

    cursor =
      result.rows[result.rows.length - 1].$id;

  } while (cursor);

  return rows;
}

async function listUserNameMap(req) {
  const usersApi=new Users(createAdminClient(req));
  const map=new Map();
  let cursor=null;
  do {
    const queries=[Query.limit(100)];
    if(cursor)queries.push(Query.cursorAfter(cursor));
    const page=await usersApi.list({queries});
    const batch=Array.isArray(page.users)?page.users:[];
    for(const user of batch)map.set(user.$id,String(user.name||"").trim());
    if(batch.length<100)break;
    cursor=batch[batch.length-1].$id;
  } while(cursor && map.size<10000);
  return map;
}

// Resolve the exact creator IDs stored on transactions as well as the user list.
// This avoids assumptions about username formats (for example, fin001/fin002).
async function resolveUserNameMap(req,userIds=[]) {
  // Resolve only the users referenced by the requested records. Listing every
  // account on each report load creates unnecessary API work as the team grows.
  const usersApi=new Users(createAdminClient(req));
  const map=new Map();
  const ids=[...new Set(userIds.map(id=>String(id||"").trim()).filter(Boolean))];
  await Promise.all(ids.map(async userId=>{
    try {
      const user=await usersApi.get({userId});
      const name=String(user.name||"").trim();
      if(name)map.set(userId,name);
    } catch {
      // Deleted/legacy/non-auth IDs are left for the saved audit-name fallback.
    }
  }));
  return map;
}


// Fetch only rows related to a set of parent IDs. Chunking keeps Appwrite
// equal() queries within a predictable size while preserving full pagination.
async function listRowsByValues(db, tableId, attribute, values, batchSize = 50, extraQueries = []) {
  const ids = [...new Set((values || []).map(value => String(value || "").trim()).filter(Boolean))];
  if (!ids.length) return [];
  const batches = [];
  for (let index = 0; index < ids.length; index += batchSize) {
    batches.push(ids.slice(index, index + batchSize));
  }
  const results = await Promise.all(batches.map(batch =>
    listAllRows(db, tableId, [Query.equal(attribute, batch), ...extraQueries])
  ));
  return results.flat();
}

async function getOrderRows(db, orderId) {

  const [sizes, items] = await Promise.all([

    listAllRows(
      db,
      TABLES.sizes,
      [Query.equal("poId", orderId)]
    ),

    listAllRows(
      db,
      TABLES.items,
      [Query.equal("poId", orderId)]
    )

  ]);

  sizes.sort(
    (a, b) =>
      a.sizePosition - b.sizePosition
  );

  return {
    sizes,
    items
  };
}

/*
==================================================
PURCHASE ORDER VALIDATION

Items are optional.

Buyer + Style + Colour + PO is unique,
regardless of order date.
==================================================
*/

function validatePurchaseOrder(data) {

  const buyer = clean(data.buyer);
  const style = clean(data.style);
  const colour = clean(data.colour);
  const po = clean(data.po);
  const date = clean(data.date);

  if (
    !buyer ||
    !style ||
    !colour ||
    !po ||
    !validDate(date)
  ) {
    throw httpError(
      400,
      "Date, Buyer, Style, Colour and PO are required."
    );
  }

  if (
    buyer.length > 150 ||
    style.length > 150 ||
    colour.length > 100 ||
    po.length > 120
  ) {
    throw httpError(
      400,
      "One or more fields exceed the allowed length."
    );
  }

  if (
    !Array.isArray(data.sizes) ||
    data.sizes.length < 1 ||
    data.sizes.length > 12
  ) {
    throw httpError(
      400,
      "Enter between 1 and 12 sizes."
    );
  }

  const sizes = data.sizes.map((row, index) => {

    const size = clean(
      row.size ?? row.sizeLabel
    );

    const quantity = row.quantity;

    if (
      !size ||
      size.length > 60 ||
      !validQuantity(quantity)
    ) {
      throw httpError(
        400,
        "Invalid size or quantity at position " +
        (index + 1)
      );
    }

    return {
      size,
      quantity,
      position: index + 1
    };
  });

  const uniqueSizes = new Set(
    sizes.map(s => normalize(s.size))
  );

  if (uniqueSizes.size !== sizes.length) {
    throw httpError(
      400,
      "Duplicate size names are not allowed."
    );
  }

  let inciemData=null;
  if(data.inciemData && data.inciemData.enabled===true){
    const rawInc=data.inciemData;
    if(!Array.isArray(rawInc.sizes)||rawInc.sizes.length<1||rawInc.sizes.length>12||!Array.isArray(rawInc.items)||rawInc.items.length<1||rawInc.items.length>6){
      throw httpError(400,"INCIEM mode requires 1-12 sizes and 1-6 INCIEM rows.");
    }
    const incSizes=rawInc.sizes.map(clean);
    if(incSizes.some(s=>!s||s.length>60)||new Set(incSizes.map(normalize)).size!==incSizes.length) throw httpError(400,"INCIEM size names are missing, too long or duplicated.");
    const names=rawInc.items.map(row=>clean(row.name));
    if(names.some(n=>!n||n.length>100)||new Set(names.map(normalize)).size!==names.length) throw httpError(400,"INCIEM names/codes are missing, too long or duplicated.");
    const incItems=rawInc.items.map((row,index)=>{
      if(!Array.isArray(row.quantities)||row.quantities.length!==incSizes.length||row.quantities.some(v=>!validQuantity(v))) throw httpError(400,"Invalid INCIEM quantities in row "+(index+1)+".");
      return {name:names[index],quantities:row.quantities};
    });
    const aggregate=incSizes.map((size,index)=>({size,quantity:incItems.reduce((sum,row)=>sum+row.quantities[index],0),position:index+1}));
    sizes.splice(0,sizes.length,...aggregate);
    inciemData={enabled:true,sizes:incSizes,items:incItems};
  }

  const total = sizes.reduce(
    (sum, row) => sum + row.quantity,
    0
  );

  if (
    !Number.isSafeInteger(total) ||
    total <= 0
  ) {
    throw httpError(
      400,
      "Total Order Quantity must be greater than zero."
    );
  }

  /*
  Items are optional.
  An empty array is accepted.
  */

  const rawItems = data.items ?? [];

  if (!Array.isArray(rawItems)) {
    throw httpError(
      400,
      "Items must be an array."
    );
  }

  const items = rawItems.map(item => {

    const name = clean(
      item.name ?? item.itemName
    );

    const mode =
      item.mode ?? item.itemMode;
    const multiplier = item.multiplier == null || item.multiplier === "" ? 1 : Number(item.multiplier);

    if (
      !name ||
      name.length > 200 ||
      !["size", "flat"].includes(mode) ||
      !Number.isSafeInteger(multiplier) ||
      multiplier < 1 ||
      multiplier > 100
    ) {
      throw httpError(
        400,
        "Invalid item name, reporting mode or multiplier (use a whole number from 1 to 100)."
      );
    }

    return {
      id: item.id ? clean(item.id) : "",
      name,
      mode,
      multiplier
    };
  });

  const uniqueItems = new Set(
    items.map(i => normalize(i.name))
  );

  if (uniqueItems.size !== items.length) {
    throw httpError(
      400,
      "Duplicate item names are not allowed."
    );
  }

  return {
    buyer,
    style,
    colour,
    po,
    date,
    sizes,
    items,
    inciemData,
    total
  };
}

/*
==================================================
DUPLICATE CHECK

The database unique index is the final
protection against concurrent exact duplicates.

This additional check handles capitalization
and spacing differences.
==================================================
*/

async function checkDuplicate(db, data, excludeId = null) {

  const orders = await listAllRows(
    db,
    TABLES.orders
  );

  return orders.find(row => {

    if (row.$id === excludeId) {
      return false;
    }

    return (
      normalize(row.buyer) === normalize(data.buyer) &&
      normalize(row.style) === normalize(data.style) &&
      normalize(row.colour) === normalize(data.colour) &&
      normalize(row.po) === normalize(data.po)
    );
  });
}

/*
==================================================
CREATE RELATED ROWS
==================================================
*/

async function createSizeRows(
  db,
  orderId,
  sizes,
  createdIds
) {

  for (const size of sizes) {

    const row = await db.createRow({
      databaseId: DATABASE,
      tableId: TABLES.sizes,
      rowId: ID.unique(),
      data: {
        poId: orderId,
        sizeLabel: size.size,
        sizeOrder: size.quantity,
        sizePosition: size.position
      }
    });

    createdIds.push({
      tableId: TABLES.sizes,
      rowId: row.$id
    });
  }
}

async function createItemRows(
  db,
  orderId,
  items,
  createdIds
) {

  for (const item of items) {

    const row = await db.createRow({
      databaseId: DATABASE,
      tableId: TABLES.items,
      rowId: ID.unique(),
      data: {
        poId: orderId,
        itemName: item.name,
        itemMode: item.mode,
        multiplier: item.multiplier ?? 1,
        isActive: true
      }
    });

    createdIds.push({
      tableId: TABLES.items,
      rowId: row.$id
    });
  }
}

/*
==================================================
COMPENSATING ROLLBACK

If creation fails, attempt to remove
the records created by that request.

This is not a guaranteed atomic transaction.
==================================================
*/

async function rollbackCreated(db, createdIds, errorLog) {

  const failures = [];

  for (
    const entry of [...createdIds].reverse()
  ) {

    try {

      await db.deleteRow({
        databaseId: DATABASE,
        tableId: entry.tableId,
        rowId: entry.rowId
      });

    } catch (err) {

      failures.push({
        table: entry.tableId,
        id: entry.rowId
      });

      errorLog(
        "Rollback failed for table " +
        entry.tableId
      );
    }
  }

  return failures;
}

/*
==================================================
GET PURCHASE ORDERS
==================================================
*/

async function getPurchaseOrderSummaries(req,res) {
  await authenticate(req,["admin","reporter","viewer"]);
  const db=dbClient(req);
  const [orders,allItems]=await Promise.all([
    listAllRows(db,TABLES.orders),
    listAllRows(db,TABLES.items)
  ]);
  const userNames=await resolveUserNameMap(req,orders.map(order=>order.createdBy));
  const itemsByOrder=new Map();
  for(const item of allItems){
    if(item.isActive===false)continue;
    if(!itemsByOrder.has(item.poId))itemsByOrder.set(item.poId,[]);
    itemsByOrder.get(item.poId).push(item);
  }
  return respond(res,200,{
    success:true,
    count:orders.length,
    purchaseOrders:orders.map(order=>({
      id:order.$id,
      createdAt:order.$createdAt||order.updatedAt||"",
      date:order.orderDate?.slice(0,10)||"",
      buyer:order.buyer,
      style:order.style,
      colour:order.colour,
      po:order.po,
      total:Number(order.orderTotal)||0,
      createdBy:order.createdBy||"",
      createdByName:userNames.get(String(order.createdBy||"").trim())||"",
      items:(itemsByOrder.get(order.$id)||[]).map(item=>({
        id:item.$id,
        name:item.itemName,
        mode:item.itemMode,
        multiplier:Number(item.multiplier)||1
      }))
    }))
  });
}

async function getPurchaseOrderDetails(req,res,orderId) {
  await authenticate(req,["admin","reporter","viewer"]);
  const db=dbClient(req);
  const order=await db.getRow({databaseId:DATABASE,tableId:TABLES.orders,rowId:orderId});
  const [sizes,items,history]=await Promise.all([
    listAllRows(db,TABLES.sizes,[Query.equal("poId",orderId)]),
    listAllRows(db,TABLES.items,[Query.equal("poId",orderId)]),
    listAllRows(db,TABLES.history,[Query.equal("recordId",orderId),Query.equal("tableName","purchase_orders")])
  ]);
  const userNames=await resolveUserNameMap(req,[order.createdBy,...history.map(row=>row.editorId)]);
  const auditHistory=history.map(entry=>{
    let snapshot={};try{snapshot=JSON.parse(entry.beforeJson||"{}");}catch{}
    return {
      id:entry.$id,editorId:entry.editorId,
      editorName:snapshot.actorName||userNames.get(entry.editorId)||"",
      action:snapshot.action||"edited",
      editedAt:entry.editedAt||entry.$createdAt||"",
      changes:{before:snapshot.before??null,after:snapshot.after??null}
    };
  }).sort((a,b)=>String(b.editedAt).localeCompare(String(a.editedAt)));
  sizes.sort((a,b)=>a.sizePosition-b.sizePosition);
  return respond(res,200,{
    success:true,
    purchaseOrder:{
      id:order.$id,createdAt:order.$createdAt||order.updatedAt||"",
      date:order.orderDate?.slice(0,10)||"",buyer:order.buyer,style:order.style,
      colour:order.colour,po:order.po,total:Number(order.orderTotal)||0,
      inciemData:(()=>{try{return order.inciemData?JSON.parse(order.inciemData):null;}catch{return null;}})(),
      createdBy:order.createdBy||"",
      createdByName:auditHistory.find(x=>x.action==="created")?.editorName||userNames.get(String(order.createdBy||"").trim())||"",
      auditHistory,
      sizes:sizes.map(row=>({id:row.$id,size:row.sizeLabel,quantity:row.sizeOrder,position:row.sizePosition})),
      items:items.filter(row=>row.isActive!==false).map(row=>({id:row.$id,name:row.itemName,mode:row.itemMode,multiplier:Number(row.multiplier)||1})),
    }
  });
}

async function getPurchaseOrderAuditBatch(req,res,orderIds) {
  await authenticate(req,["admin","reporter","viewer"]);
  const db=dbClient(req);
  const history=await listRowsByValues(db,TABLES.history,"recordId",orderIds,50,[Query.equal("tableName","purchase_orders")]);
  const userNames=await resolveUserNameMap(req,history.map(row=>row.editorId));
  const grouped=new Map();
  for(const entry of history){
    if(!grouped.has(entry.recordId))grouped.set(entry.recordId,[]);
    let snapshot={};try{snapshot=JSON.parse(entry.beforeJson||"{}");}catch{}
    grouped.get(entry.recordId).push({
      id:entry.$id,editorId:entry.editorId,
      editorName:snapshot.actorName||userNames.get(entry.editorId)||"",
      action:snapshot.action||"edited",
      editedAt:entry.editedAt||entry.$createdAt||"",
      changes:{before:snapshot.before??null,after:snapshot.after??null}
    });
  }
  return respond(res,200,{
    success:true,
    purchaseOrders:orderIds.map(id=>({
      id,auditHistory:(grouped.get(id)||[]).sort((a,b)=>String(b.editedAt).localeCompare(String(a.editedAt)))
    }))
  });
}

async function getPurchaseOrders(req, res) {

  await authenticate(req, ["admin", "reporter", "viewer"]);
  const db = dbClient(req);
  const [orders,allHistory] = await Promise.all([
    listAllRows(db,TABLES.orders),
    listAllRows(db,TABLES.history,[Query.equal("tableName","purchase_orders")])
  ]);
  const orderIds = orders.map(order => order.$id);
  // Load child rows in batches instead of issuing two extra queries per PO.
  const [allSizes,allItems] = await Promise.all([
    listRowsByValues(db,TABLES.sizes,"poId",orderIds),
    listRowsByValues(db,TABLES.items,"poId",orderIds)
  ]);
  const sizesByOrder = new Map();
  for (const size of allSizes) {
    if (!sizesByOrder.has(size.poId)) sizesByOrder.set(size.poId, []);
    sizesByOrder.get(size.poId).push(size);
  }
  for (const rows of sizesByOrder.values()) rows.sort((a,b)=>a.sizePosition-b.sizePosition);
  const itemsByOrder = new Map();
  for (const item of allItems) {
    if (!itemsByOrder.has(item.poId)) itemsByOrder.set(item.poId, []);
    itemsByOrder.get(item.poId).push(item);
  }
  const userNames=await resolveUserNameMap(req,[
    ...orders.map(row=>row.createdBy),
    ...allHistory.map(row=>row.editorId)
  ]);
  const historyByOrder = new Map();
  for (const entry of allHistory) {
    if (!historyByOrder.has(entry.recordId)) historyByOrder.set(entry.recordId, []);
    let snapshot={}; try { snapshot=JSON.parse(entry.beforeJson||"{}"); } catch {}
    historyByOrder.get(entry.recordId).push({
      id:entry.$id, editorId:entry.editorId, editorName:snapshot.actorName||userNames.get(entry.editorId)||"",
      action:snapshot.action||"edited", editedAt:entry.editedAt||entry.$createdAt||"",
      changes:{before:snapshot.before??null,after:snapshot.after??null}
    });
  }
  const output = [];

  for (const order of orders) {
    const related = {
      sizes: sizesByOrder.get(order.$id) || [],
      items: itemsByOrder.get(order.$id) || []
    };

    output.push({

      id: order.$id,

      createdAt: order.$createdAt || order.updatedAt || "",

      date:
        order.orderDate?.slice(0, 10),

      buyer: order.buyer,

      style: order.style,

      colour: order.colour,

      po: order.po,

      total: order.orderTotal,
      inciemData: (()=>{try{return order.inciemData?JSON.parse(order.inciemData):null;}catch{return null;}})(),

      createdBy: order.createdBy,
      createdByName: (historyByOrder.get(order.$id)||[]).find(x=>x.action==="created")?.editorName||userNames.get(order.createdBy)||"",
      createdAt: order.$createdAt || "",
      auditHistory: (historyByOrder.get(order.$id)||[]).sort((a,b)=>String(b.editedAt).localeCompare(String(a.editedAt))),
      sizes: related.sizes.map(s => ({
        id: s.$id,
        size: s.sizeLabel,
        quantity: s.sizeOrder,
        position: s.sizePosition
      })),

      items: related.items.filter(i=>i.isActive!==false).map(i => ({
        id: i.$id,
        name: i.itemName,
        mode: i.itemMode,
        multiplier: Number(i.multiplier)||1
      }))

    });
  }

  return respond(res, 200, {
    success: true,
    count: output.length,
    purchaseOrders: output
  });
}

/*
==================================================
POST PURCHASE ORDER
==================================================
*/

async function createPurchaseOrder(
  req,
  res,
  errorLog
) {

  const user = await authenticate(
    req,
    ["admin", "reporter"]
  );

  const data = validatePurchaseOrder(
    getBody(req)
  );

  const db = dbClient(req);

  const duplicate = await checkDuplicate(
    db,
    data
  );

  if (duplicate) {

    throw httpError(
      409,
      "This Buyer + Style + Colour + PO already exists."
    );
  }

  const createdIds = [];

  let order;

  try {

    order = await db.createRow({

      databaseId: DATABASE,

      tableId: TABLES.orders,

      rowId: ID.unique(),

      data: {

        buyer: data.buyer,

        style: data.style,

        colour: data.colour,

        po: data.po,

        orderDate:
          toDateTime(data.date),

        orderTotal: data.total,
        inciemData: data.inciemData ? JSON.stringify(data.inciemData) : "",

        createdBy: user.id,

        updatedAt:
          new Date().toISOString()

      }

    });

    createdIds.push({
      tableId: TABLES.orders,
      rowId: order.$id
    });

    await createSizeRows(
      db,
      order.$id,
      data.sizes,
      createdIds
    );

    /*
    Optional items:
    If no items exist, nothing is inserted.
    */

    await createItemRows(
      db,
      order.$id,
      data.items,
      createdIds
    );
    await saveEditHistory(db,"purchase_orders",order.$id,user,null,{
      order:{buyer:data.buyer,style:data.style,colour:data.colour,po:data.po,orderDate:toDateTime(data.date),orderTotal:data.total},
      sizes:data.sizes,items:data.items,inciemData:data.inciemData||null
    },"created");

  } catch (err) {

    const rollbackFailures =
      await rollbackCreated(
        db,
        createdIds,
        errorLog
      );

    if (rollbackFailures.length) {

      errorLog(
        "Incomplete rollback for PO creation."
      );

      throw httpError(
        500,
        "Purchase Order saving failed and cleanup was incomplete. Administrator review is required."
      );
    }

    if (err.code === 409) {
      throw httpError(
        409,
        "Duplicate Purchase Order or related record."
      );
    }

    throw httpError(
      500,
      "Purchase Order saving failed. Created records were rolled back."
    );
  }

  return respond(res, 201, {

    success: true,

    message:
      "Purchase Order saved successfully.",

    purchaseOrderId:
      order.$id,

    buyer:
      data.buyer,

    style:
      data.style,

    colour:
      data.colour,

    po:
      data.po,

    totalOrderQuantity:
      data.total,

    sizeCount:
      data.sizes.length,

    itemCount:
      data.items.length,

    createdBy:
      user.id

  });
}

/*
==================================================
EDIT HISTORY
==================================================
*/

async function saveEditHistory(
  db,
  tableName,
  recordId,
  user,
  before,
  after,
  action="edited"
) {

  return db.createRow({

    databaseId: DATABASE,

    tableId: TABLES.history,

    rowId: ID.unique(),

    data: {

      tableName,

      recordId,

      editorId: user.id,

      editedAt:
        new Date().toISOString(),

      // The Appwrite edit_history table has a column limit.
      // Keep both snapshots together in the existing beforeJson field.
      beforeJson:
        JSON.stringify({ before, after, actorName:user.name||"", action })

    }

  });
}

/*
==================================================
PUT PURCHASE ORDER

This version updates:
- Date
- Buyer
- Style
- Colour
- PO
- Total Order Quantity
- Size quantities
- Item names and modes

Existing child rows are replaced.

Do not edit a PO with dependent Received /
Delivered transactions until movement
compatibility checks are implemented.
==================================================
*/

async function updatePurchaseOrder(req,res,orderId,errorLog) {
  const user=await authenticate(req,["admin","reporter"]);
  const data=validatePurchaseOrder(getBody(req));
  const db=dbClient(req);
  const existing=await db.getRow({databaseId:DATABASE,tableId:TABLES.orders,rowId:orderId});
  if(await checkDuplicate(db,data,orderId)) throw httpError(409,"Another Purchase Order already uses this Buyer + Style + Colour + PO.");
  const related=await getOrderRows(db,orderId);
  const movements=await listAllRows(db,TABLES.movements,[Query.equal("poId",orderId)]);
  const before={order:{buyer:existing.buyer,style:existing.style,colour:existing.colour,po:existing.po,orderDate:existing.orderDate,orderTotal:existing.orderTotal},sizes:related.sizes.map(x=>({size:x.sizeLabel,quantity:x.sizeOrder,position:x.sizePosition})),items:related.items.filter(x=>x.isActive!==false).map(x=>({name:x.itemName,mode:x.itemMode,multiplier:Number(x.multiplier)||1})),inciemData:existing.inciemData||null};
  const created=[];
  try {
    // Reconcile size rows in place. Reusing matching rows avoids unique-index
    // conflicts and keeps existing size row IDs stable; movement_details remain
    // historical snapshots and are never rewritten.
    const matchedSizeIds=new Set();
    for(const size of data.sizes){
      const existingSize=related.sizes.find(row =>
        !matchedSizeIds.has(row.$id) &&
        normalize(row.sizeLabel)===normalize(size.size)
      );
      if(existingSize){
        matchedSizeIds.add(existingSize.$id);
        await db.updateRow({
          databaseId:DATABASE,
          tableId:TABLES.sizes,
          rowId:existingSize.$id,
          data:{
            sizeLabel:size.size,
            sizeOrder:size.quantity,
            sizePosition:size.position
          }
        });
      }else{
        const row=await db.createRow({
          databaseId:DATABASE,
          tableId:TABLES.sizes,
          rowId:ID.unique(),
          data:{
            poId:orderId,
            sizeLabel:size.size,
            sizeOrder:size.quantity,
            sizePosition:size.position
          }
        });
        created.push({tableId:TABLES.sizes,rowId:row.$id});
      }
    }

    // Keep item rows referenced by old movements unchanged. Archive the old active
    // structure and create the new structure so historic item names remain stable.
    const usedItemIds=new Set(movements.map(m=>m.itemId));
    const oldActive=related.items.filter(x=>x.isActive!==false);
    const reusable=[];
    const matchedIndexes=new Set();
    for(const row of oldActive){
      const match=data.items.findIndex((i,index)=>!matchedIndexes.has(index)&&(
        (i.id && i.id===row.$id) ||
        (!i.id && normalize(i.name)===normalize(row.itemName) && i.mode===row.itemMode)
      ));
      if(match>=0){
        reusable.push({row,index:match});
        matchedIndexes.add(match);
      }else if(usedItemIds.has(row.$id)){
        await db.updateRow({databaseId:DATABASE,tableId:TABLES.items,rowId:row.$id,data:{isActive:false}});
      }else{
        await db.deleteRow({databaseId:DATABASE,tableId:TABLES.items,rowId:row.$id});
      }
    }
    // Add all requested current items not matched to an existing stable item ID.
    const requestedItems=Array.isArray(data.items)?data.items:[];
    for(let itemIndex=0;itemIndex<requestedItems.length;itemIndex++){
      const item=requestedItems[itemIndex];
      if(!matchedIndexes.has(itemIndex)){
        const row=await db.createRow({databaseId:DATABASE,tableId:TABLES.items,rowId:ID.unique(),data:{poId:orderId,itemName:item.name,itemMode:item.mode,multiplier:item.multiplier??1,isActive:true}});
        created.push({tableId:TABLES.items,rowId:row.$id});
      }
    }
    // Keep legacy rows visible as current only if they match the submitted structure.
    for(const {row,index} of reusable){
      const requested=requestedItems[index];
      await db.updateRow({databaseId:DATABASE,tableId:TABLES.items,rowId:row.$id,data:{
        isActive:true,
        itemName:requested?.name??row.itemName,
        multiplier:requested?.multiplier??1
      }});
    }
    await db.updateRow({databaseId:DATABASE,tableId:TABLES.orders,rowId:orderId,data:{buyer:data.buyer,style:data.style,colour:data.colour,po:data.po,orderDate:toDateTime(data.date),orderTotal:data.total,inciemData:data.inciemData?JSON.stringify(data.inciemData):"",updatedAt:new Date().toISOString()}});
    await saveEditHistory(db,"purchase_orders",orderId,user,before,{order:{buyer:data.buyer,style:data.style,colour:data.colour,po:data.po,orderDate:toDateTime(data.date),orderTotal:data.total},sizes:data.sizes,items:requestedItems,inciemData:data.inciemData});
    // Delete removed size rows only after the replacement structure and header
    // have been saved successfully.
    for(const row of related.sizes){
      if(!matchedSizeIds.has(row.$id)){
        await db.deleteRow({databaseId:DATABASE,tableId:TABLES.sizes,rowId:row.$id});
      }
    }
  } catch(err) {
    // Preserve the underlying Appwrite error for diagnosis. Never log request
    // headers, JWTs, API keys, or submitted form data.
    const diagnostic = String(err?.message || "Unknown Appwrite error").slice(0, 600);
    const errorCode = String(err?.code || "unknown");
    errorLog("Purchase Order update failed. Appwrite code: " + errorCode + ". Error: " + diagnostic);
    await rollbackCreated(db,created,errorLog);
    throw httpError(
      500,
      "Purchase Order update failed. Appwrite code: " + errorCode + ". Details: " + diagnostic
    );
  }
  return respond(res,200,{success:true,message:"Purchase Order updated successfully.",purchaseOrderId:orderId});
}

async function deletePurchaseOrder(req,res,orderId) {
  const user=await authenticate(req,["admin"]);
  const db=dbClient(req);
  await db.getRow({databaseId:DATABASE,tableId:TABLES.orders,rowId:orderId});
  const [movements,items,sizes]=await Promise.all([
    listAllRows(db,TABLES.movements,[Query.equal("poId",orderId)]),
    listAllRows(db,TABLES.items,[Query.equal("poId",orderId)]),
    listAllRows(db,TABLES.sizes,[Query.equal("poId",orderId)])
  ]);
  const ids=movements.map(x=>x.$id);
  const detailBatches=await Promise.all(
    Array.from({length:Math.ceil(ids.length/50)},(_,index)=>
      listAllRows(db,TABLES.movementDetails,[
        Query.equal("movementId",ids.slice(index*50,(index+1)*50))
      ])
    )
  );
  for(const row of detailBatches.flat()) await db.deleteRow({databaseId:DATABASE,tableId:TABLES.movementDetails,rowId:row.$id});
  for(const row of movements) await db.deleteRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:row.$id});
  for(const row of items) await db.deleteRow({databaseId:DATABASE,tableId:TABLES.items,rowId:row.$id});
  for(const row of sizes) await db.deleteRow({databaseId:DATABASE,tableId:TABLES.sizes,rowId:row.$id});
  await db.deleteRow({databaseId:DATABASE,tableId:TABLES.orders,rowId:orderId});
  return respond(res,200,{success:true,message:"Purchase Order and all linked transactions deleted.",deletedBy:user.id});
}

/*
==================================================
ADD ITEM TO EXISTING PURCHASE ORDER
==================================================
*/

async function addItemToPurchaseOrder(req, res, orderId) {

  const user = await authenticate(
    req,
    ["admin", "reporter"]
  );

  const data = getBody(req);

  const itemName = clean(data.itemName);
  const itemMode = clean(data.itemMode);
  const multiplier = data.multiplier == null || data.multiplier === "" ? 1 : Number(data.multiplier);

  if (!Number.isSafeInteger(multiplier) || multiplier < 1 || multiplier > 100) {
    throw httpError(400,"Multiplier must be a whole number from 1 to 100.");
  }

  if (!itemName || itemName.length > 200) {
    throw httpError(
      400,
      "Enter a valid item name (maximum 200 characters)."
    );
  }

  if (!["size", "flat"].includes(itemMode)) {
    throw httpError(
      400,
      "Select Size-wise or Not Size-wise."
    );
  }

  const db = dbClient(req);

  // Verify that the Purchase Order exists.
  try {

    await db.getRow({
      databaseId: DATABASE,
      tableId: TABLES.orders,
      rowId: orderId
    });

  } catch (err) {

    if (err.code === 404) {
      throw httpError(
        404,
        "Purchase Order not found."
      );
    }

    throw err;
  }

  // Check previously saved items.
  const existingItems = await listAllRows(
    db,
    TABLES.items,
    [Query.equal("poId", orderId)]
  );

  const duplicate = existingItems.some(
    item => normalize(item.itemName) === normalize(itemName)
  );

  if (duplicate) {
    throw httpError(
      409,
      "This item already exists for the selected Purchase Order."
    );
  }

  // Save the new item.
  let savedItem;

  try {

    savedItem = await db.createRow({
      databaseId: DATABASE,
      tableId: TABLES.items,
      rowId: ID.unique(),
      data: {
        poId: orderId,
        itemName,
        itemMode,
        multiplier,
        isActive: true
      }
    });

  } catch (err) {

    if (err.code === 409) {
      throw httpError(
        409,
        "Duplicate item. Saving blocked."
      );
    }

    throw err;
  }

  return respond(res, 201, {
    success: true,
    message: "Item added successfully.",
    purchaseOrderId: orderId,
    item: {
      id: savedItem.$id,
      name: savedItem.itemName,
      mode: savedItem.itemMode,
      multiplier: Number(savedItem.multiplier)||1
    },
    addedBy: user.id
  });
}

/*
==================================================
RECEIVED / DELIVERED CLOUD TRANSACTIONS
==================================================
*/

async function getMovementSummaries(req,res) {
  await authenticate(req, ["admin","reporter","viewer"]);
  const db=dbClient(req);
  const movements=await listAllRows(db,TABLES.movements);
  const [userNames,items]=await Promise.all([
    resolveUserNameMap(req,movements.map(m=>m.createdBy)),
    listRowsByValues(db,TABLES.items,"$id",[...new Set(movements.map(m=>m.itemId).filter(Boolean))])
  ]);
  const itemById=new Map(items.map(item=>[item.$id,item]));
  return respond(res,200,{
    success:true,
    movements:movements.map(m=>({
      id:m.$id,
      createdAt:m.$createdAt||"",
      createdBy:m.createdBy||"",
      createdByName:userNames.get(String(m.createdBy||"").trim())||"",
      updatedBy:m.updatedBy||"",
      updatedAt:m.updatedAt||"",
      poId:m.poId,
      itemId:m.itemId,
      item:itemById.get(m.itemId)?.itemName||m.itemNameSnapshot||"Unknown item",
      multiplier:Number(itemById.get(m.itemId)?.multiplier)||1,
      date:m.reportDate?.slice(0,10)||"",
      type:m.movementType,
      totalQty:m.totalQty
    }))
  });
}

async function getMovements(req, res, purchaseOrderId = null, movementIdsFilter = null) {
  await authenticate(req, ["admin", "reporter", "viewer"]);
  const db = dbClient(req);
  // All Orders report requests are scoped to one PO to avoid reading unrelated transactions.
  const movements = movementIdsFilter
    ? await listRowsByValues(db,TABLES.movements,"$id",movementIdsFilter)
    : await listAllRows(
        db,
        TABLES.movements,
        purchaseOrderId ? [Query.equal("poId", purchaseOrderId)] : []
      );
  const movementIds = movements.map(m => m.$id);
  const orderIds = [...new Set(movements.map(m => m.poId).filter(Boolean))];
  // Load only the PO rows, movement snapshots, and matching audit rows first.
  const [orders,details,auditRows] = await Promise.all([
    listRowsByValues(db,TABLES.orders,"$id",orderIds),
    listRowsByValues(db,TABLES.movementDetails,"movementId",movementIds),
    listRowsByValues(db,TABLES.history,"recordId",movementIds,50,[Query.equal("tableName","item_movements")])
  ]);
  const detailMovementIds=new Set(details.map(row=>row.movementId));
  // Item rows are only a fallback for legacy movements without saved detail
  // snapshots or without an item-name snapshot.
  // Always resolve current item metadata so renamed items appear consistently
  // in historical movement views without modifying immutable transaction rows.
  const neededItemIds=[...new Set(movements.map(m=>m.itemId).filter(Boolean))];
  const items=await listRowsByValues(db,TABLES.items,"$id",neededItemIds);
  const sizeModeItemIds=new Set(items.filter(item=>item.itemMode==="size").map(item=>item.$id));
  const legacySizePoIds=[...new Set(movements
    .filter(m=>!detailMovementIds.has(m.$id)&&sizeModeItemIds.has(m.itemId))
    .map(m=>m.poId)
    .filter(Boolean))];
  // Size rows are only needed as a fallback for legacy transactions without
  // immutable movement-detail snapshots. New transactions already carry labels.
  const sizes=await listRowsByValues(db,TABLES.sizes,"poId",legacySizePoIds);
  const userNames=await resolveUserNameMap(req,[
    ...movements.map(m=>m.createdBy),
    ...auditRows.map(row=>row.editorId)
  ]);
  const movementHistory = new Map();
  for(const entry of auditRows.filter(x=>x.tableName==="item_movements")){
    if(!movementHistory.has(entry.recordId))movementHistory.set(entry.recordId,[]);
    let snapshot={};try{snapshot=JSON.parse(entry.beforeJson||"{}");}catch{}
    movementHistory.get(entry.recordId).push({id:entry.$id,editorId:entry.editorId,editorName:snapshot.actorName||userNames.get(entry.editorId)||"",action:snapshot.action||"edited",editedAt:entry.editedAt||entry.$createdAt||"",changes:{before:snapshot.before??null,after:snapshot.after??null}});
  }
  const orderById = new Map(orders.map(x => [x.$id, x]));
  const itemById = new Map(items.map(x => [x.$id, x]));
  const sizesByPo = new Map();
  for (const row of sizes) {
    if (!sizesByPo.has(row.poId)) sizesByPo.set(row.poId, []);
    sizesByPo.get(row.poId).push(row);
  }
  for (const rows of sizesByPo.values()) rows.sort((a,b)=>a.sizePosition-b.sizePosition);
  const detailsByMovement = new Map();
  for (const d of details) {
    if (!detailsByMovement.has(d.movementId)) detailsByMovement.set(d.movementId, []);
    detailsByMovement.get(d.movementId).push(d);
  }
  const output = movements.map(m => {
    const item = itemById.get(m.itemId);
    const audit = (movementHistory.get(m.$id)||[]).slice().sort((a,b)=>String(b.editedAt).localeCompare(String(a.editedAt)));
    const deliveredTo = audit.map(entry=>entry.changes?.after?.deliveredTo).find(value=>typeof value==="string"&&value.trim())||"";
    const challanNumber = audit.map(entry=>entry.changes?.after?.challanNumber).find(value=>typeof value==="string"&&value.trim())||"";
    const po = orderById.get(m.poId);
    const poSizes = sizesByPo.get(m.poId) || [];
    const detailRows = detailsByMovement.get(m.$id) || [];
    // Each detail row is an immutable snapshot. INCIEM transactions can repeat
    // a size label for different INCIEM rows, so preserve rows rather than keying by size alone.
    const labels = detailRows.length
      ? detailRows.map(d=>d.sizeLabel)
      : (item?.itemMode === "size" ? poSizes.map(x=>x.sizeLabel) : ["Overall"]);
    const inciemLabels = detailRows.length
      ? detailRows.map(d=>d.inciemLabel||"")
      : labels.map(()=> "");
    return {
      id: m.$id, createdAt: m.$createdAt || "", createdBy:m.createdBy||"", createdByName:userNames.get(String(m.createdBy||"").trim())||(movementHistory.get(m.$id)||[]).find(x=>x.action==="created")?.editorName||"", updatedBy:m.updatedBy||"", updatedAt:m.updatedAt||"", deliveredTo, challanNumber, auditHistory:audit, poId: m.poId, itemId: m.itemId,
      item: item?.itemName || m.itemNameSnapshot || "Unknown item",
      date: m.reportDate?.slice(0,10) || "",
      type: m.movementType,
      totalQty: m.totalQty,
      values: detailRows.length ? detailRows.map(d=>d.quantity||0) : labels.map(()=>0),
      labels,
      inciemLabels,
      buyer: po?.buyer || "", style: po?.style || "",
      colour: po?.colour || "", po: po?.po || ""
    };
  });
  return respond(res, 200, { success:true, movements:output });
}

async function updateMovement(req,res,movementId) {
  const user = await authenticate(req, ["admin","reporter"]);
  const data = getBody(req);
  const date = clean(data.date);
  const type = clean(data.type);
  const values = data.values;
  const deliveredTo = type==="Delivered"?clean(data.deliveredTo):"";
  const challanNumber = type==="Received"?clean(data.challanNumber):"";
  if (!validDate(date) || !["Received","Delivered"].includes(type)) {
    throw httpError(400,"Enter a valid reporting date and transaction type.");
  }
  if(type==="Delivered"&&!deliveredTo)throw httpError(400,"Enter the recipient's name for this delivery.");
  if(type==="Received"&&!challanNumber)throw httpError(400,"Challan Number is required for every Received transaction.");
  if (!Array.isArray(values) || values.length < 1 || values.length > 100 || values.some(v=>!validMovementQuantity(v)) || values.every(v=>v===0)) {
    throw httpError(400,"Enter valid non-zero quantities.");
  }
  const db = dbClient(req);
  const movement = await db.getRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:movementId});
  const details = await listAllRows(db,TABLES.movementDetails,[Query.equal("movementId",movementId)]);
  const previousAudit=await listAllRows(db,TABLES.editHistory,[Query.equal("recordId",movementId),Query.equal("tableName","item_movements")]);
  const previousChallan=previousAudit.map(entry=>entry.changes?.after?.challanNumber).find(value=>typeof value==="string"&&value.trim())||"";
  const beforeSnapshot={date:movement.reportDate,movementType:movement.movementType,totalQty:movement.totalQty,challanNumber:previousChallan,values:details.map(d=>({label:d.sizeLabel,inciem:d.inciemLabel||"",quantity:d.quantity}))};
  if (details.length !== values.length) {
    throw httpError(409,"Saved quantity structure does not match this edit. No changes were made.");
  }
  const ordered = details.slice().sort((a,b)=>a.sizeLabel.localeCompare(b.sizeLabel));
  // Match values against the same size-label order sent by the UI.
  const labels = Array.isArray(data.labels) ? data.labels.map(clean) : [];
  const inciemLabels = Array.isArray(data.inciemLabels) ? data.inciemLabels.map(clean) : labels.map(()=>"");
  if (labels.length !== values.length || inciemLabels.length !== values.length) {
    throw httpError(400,"The size/INCIEM labels are missing. Reload Report History and try again.");
  }
  const composite = (label,inc)=>String(inc||"")+"::"+String(label||"");
  const detailByKey = new Map(details.map(d=>[composite(d.sizeLabel,d.inciemLabel||""),d]));
  const keys=labels.map((label,i)=>composite(label,inciemLabels[i]));
  if (new Set(keys).size!==keys.length || keys.some(key=>!detailByKey.has(key))) {
    throw httpError(409,"The saved size/INCIEM structure has changed. No changes were made.");
  }
  for (let i=0;i<labels.length;i++) {
    await db.updateRow({databaseId:DATABASE,tableId:TABLES.movementDetails,rowId:detailByKey.get(keys[i]).$id,data:{quantity:values[i]}});
  }
  const totalQty = values.reduce((sum,value)=>sum+value,0);
  const afterSnapshot={date:toDateTime(date),movementType:type,totalQty,deliveredTo,challanNumber,values:labels.map((label,i)=>({label,inciem:inciemLabels[i]||"",quantity:values[i]}))};
  await db.updateRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:movementId,data:{
    reportDate:toDateTime(date),
    movementType:type,
    totalQty,
    updatedBy:user.id,
    updatedAt:new Date().toISOString()
  }});
  await saveEditHistory(db,"item_movements",movementId,user,beforeSnapshot,afterSnapshot,"edited");
  return respond(res,200,{success:true,message:"Transaction updated successfully.",movementId,totalQty});
}

async function deleteMovement(req,res,movementId) {
  const user = await authenticate(req, ["admin"]);
  const db = dbClient(req);
  await db.getRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:movementId});
  const details = await listAllRows(db,TABLES.movementDetails,[Query.equal("movementId",movementId)]);
  for (const detail of details) {
    await db.deleteRow({databaseId:DATABASE,tableId:TABLES.movementDetails,rowId:detail.$id});
  }
  await db.deleteRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:movementId});
  return respond(res,200,{success:true,message:"Transaction and its quantity details deleted.",deletedBy:user.id});
}

async function createMovement(req, res) {
  const user = await authenticate(req, ["admin", "reporter"]);
  const data = getBody(req);
  const poId = clean(data.poId);
  const itemId = clean(data.itemId);
  const date = clean(data.date);
  const type = clean(data.type);
  const values = data.values;
  const deliveredTo = type==="Delivered"?clean(data.deliveredTo):"";
  const challanNumber = type==="Received"?clean(data.challanNumber):"";
  if (!poId || !itemId || !validDate(date) || !["Received","Delivered"].includes(type)) {
    throw httpError(400, "Select a valid Purchase Order, item, date and transaction type.");
  }
  if(type==="Delivered"&&!deliveredTo)throw httpError(400,"Enter the recipient's name for this delivery.");
  if(type==="Received"&&!challanNumber)throw httpError(400,"Challan Number is required for every Received transaction.");
  if (!Array.isArray(values) || values.length < 1 || values.length > 100 || values.some(v=>!validMovementQuantity(v)) || values.every(v=>v===0)) {
    throw httpError(400, "Enter valid non-zero quantities.");
  }
  const db = dbClient(req);
  let po, item;
  try {
    [po,item] = await Promise.all([
      db.getRow({databaseId:DATABASE,tableId:TABLES.orders,rowId:poId}),
      db.getRow({databaseId:DATABASE,tableId:TABLES.items,rowId:itemId})
    ]);
  } catch { throw httpError(404, "Purchase Order or item not found."); }
  if (item.poId !== poId) throw httpError(400, "Selected item does not belong to this Purchase Order.");
  const poSizes = await listAllRows(db,TABLES.sizes,[Query.equal("poId",poId)]);
  poSizes.sort((a,b)=>a.sizePosition-b.sizePosition);
  let labels = item.itemMode === "size" ? poSizes.map(x=>x.sizeLabel) : ["Overall"];
  let inciemLabels = labels.map(()=>"");
  if(item.itemMode==="size" && data.inciemLabels!==undefined){
    const inc=(()=>{try{return po.inciemData?JSON.parse(po.inciemData):null;}catch{return null;}})();
    if(inc?.enabled){
      const names=inc.items.map(x=>x.name);
      const expected=names.length*inc.sizes.length;
      if(!Array.isArray(data.labels)||!Array.isArray(data.inciemLabels)||values.length!==expected||data.labels.length!==expected||data.inciemLabels.length!==expected){
        throw httpError(400,"Quantity fields do not match the saved INCIEM and size structure.");
      }
      labels=data.labels.map(clean);inciemLabels=data.inciemLabels.map(clean);
      const allowed=new Set(names.flatMap(name=>inc.sizes.map(size=>name+"::"+size)));
      const keys=labels.map((label,i)=>inciemLabels[i]+"::"+label);
      if(keys.some(key=>!allowed.has(key))||new Set(keys).size!==expected) throw httpError(400,"Invalid or duplicate INCIEM/size combination.");
    }
  }
  if (values.length !== labels.length) throw httpError(400, "Quantity fields do not match the saved item size structure. Reload the page and try again.");
  const totalQty = values.reduce((a,b)=>a+b,0);
  // Multiple transactions for the same PO, item, date and type are allowed.
  // Each submission is stored as its own movement record.
  let movement;
  try {
    movement = await db.createRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:ID.unique(),data:{
      poId,itemId,itemNameSnapshot:item.itemName,itemModeSnapshot:item.itemMode,reportDate:toDateTime(date),movementType:type,totalQty,
      createdBy:user.id,updatedBy:user.id,updatedAt:new Date().toISOString()
    }});
    for (let i=0;i<labels.length;i++) {
      await db.createRow({databaseId:DATABASE,tableId:TABLES.movementDetails,rowId:ID.unique(),data:{
        movementId:movement.$id,sizeLabel:labels[i],inciemLabel:inciemLabels[i]||"",quantity:values[i]
      }});
    }
    await saveEditHistory(db,"item_movements",movement.$id,user,null,{
      date:toDateTime(date),movementType:type,totalQty,deliveredTo,challanNumber,
      values:labels.map((label,i)=>({label,inciem:inciemLabels[i]||"",quantity:values[i]}))
    },"created");
  } catch (err) {
    if (movement?.$id) {
      try {
        const made = await listAllRows(db,TABLES.movementDetails,[Query.equal("movementId",movement.$id)]);
        for (const row of made) await db.deleteRow({databaseId:DATABASE,tableId:TABLES.movementDetails,rowId:row.$id});
        await db.deleteRow({databaseId:DATABASE,tableId:TABLES.movements,rowId:movement.$id});
      } catch { /* preserve original failure; administrator can inspect incomplete rollback */ }
    }
    if (err.code===409) throw httpError(409,"Duplicate movement or size detail. Saving blocked.");
    throw httpError(500,"Transaction could not be saved. Please reload and check Report History before retrying.");
  }
  return respond(res,201,{success:true,message:"Transaction saved to Appwrite Cloud.",movementId:movement.$id,totalQty});
}


/*
==================================================
ADMIN USER APPROVAL
==================================================
*/

async function listPendingUsers(req,res) {
  await authenticate(req,["admin"]);
  const usersApi=new Users(createAdminClient(req));
  const all=[];
  let cursor=null;
  do {
    const queries=[Query.limit(100)];
    if(cursor) queries.push(Query.cursorAfter(cursor));
    const page=await usersApi.list({queries});
    const batch=Array.isArray(page.users)?page.users:[];
    all.push(...batch);
    if(batch.length<100) break;
    cursor=batch[batch.length-1].$id;
  } while(cursor && all.length<10000);
  const roles=["admin","reporter","viewer"];
  const pending=all.filter(user=>Boolean(user.status) && (!Array.isArray(user.labels) || !user.labels.some(label=>roles.includes(label))))
    .sort((a,b)=>String(b.$createdAt||"").localeCompare(String(a.$createdAt||"")))
    .map(user=>({id:user.$id,name:user.name||"",email:user.email||"",createdAt:user.$createdAt||"",status:Boolean(user.status),emailVerification:Boolean(user.emailVerification)}));
  return respond(res,200,{success:true,users:pending});
}

async function approvePendingUser(req,res,userId) {
  await authenticate(req,["admin"]);
  const data=getBody(req);
  const role=clean(data.role).toLowerCase();
  if(!["reporter","viewer"].includes(role)) throw httpError(400,"Choose Reporter or Viewer for this new account.");
  const usersApi=new Users(createAdminClient(req));
  const user=await usersApi.get({userId});
  const existing=Array.isArray(user.labels)?user.labels:[];
  if(existing.some(label=>["admin","reporter","viewer"].includes(label))) throw httpError(409,"This account has already been approved.");
  const labels=[...new Set([...existing,role])];
  await usersApi.updateLabels({userId,labels});
  if(!user.status) await usersApi.updateStatus({userId,status:true});
  return respond(res,200,{success:true,message:"Account approved as "+role+". The user can now sign in.",userId,role});
}

async function rejectPendingUser(req,res,userId) {
  await authenticate(req,["admin"]);
  const usersApi=new Users(createAdminClient(req));
  const user=await usersApi.get({userId});
  const existing=Array.isArray(user.labels)?user.labels:[];
  if(existing.some(label=>["admin","reporter","viewer"].includes(label))) throw httpError(409,"An approved account cannot be rejected from the pending list.");
  await usersApi.updateStatus({userId,status:false});
  return respond(res,200,{success:true,message:"Registration rejected. This account has been disabled.",userId});
}

async function listApprovedUsers(req,res) {
  await authenticate(req,["admin"]);
  const usersApi=new Users(createAdminClient(req));
  const all=[];
  let cursor=null;
  do {
    const queries=[Query.limit(100)];
    if(cursor) queries.push(Query.cursorAfter(cursor));
    const page=await usersApi.list({queries});
    const batch=Array.isArray(page.users)?page.users:[];
    all.push(...batch);
    if(batch.length<100) break;
    cursor=batch[batch.length-1].$id;
  } while(cursor && all.length<10000);
  const roles=["admin","reporter","viewer"];
  const users=all.filter(user=>Array.isArray(user.labels)&&user.labels.some(label=>roles.includes(label)))
    .sort((a,b)=>String(b.$createdAt||"").localeCompare(String(a.$createdAt||"")))
    .map(user=>({id:user.$id,name:user.name||"",email:user.email||"",role:roles.find(role=>(user.labels||[]).includes(role))||"",createdAt:user.$createdAt||"",status:Boolean(user.status)}));
  return respond(res,200,{success:true,users});
}

async function updateApprovedUserRole(req,res,userId) {
  const actor=await authenticate(req,["admin"]);
  const data=getBody(req);
  const role=clean(data.role).toLowerCase();
  if(!["admin","reporter","viewer"].includes(role)) throw httpError(400,"Choose Admin, Reporter or Visitor.");
  if(userId===actor.id && role!=="admin") throw httpError(409,"You cannot remove your own Admin role.");
  const usersApi=new Users(createAdminClient(req));
  const target=await usersApi.get({userId});
  const existing=Array.isArray(target.labels)?target.labels:[];
  const roles=["admin","reporter","viewer"];
  if(!existing.some(label=>roles.includes(label))) throw httpError(404,"Approved user not found.");
  const labels=[...new Set([...existing.filter(label=>!roles.includes(label)),role])];
  await usersApi.updateLabels({userId,labels});
  return respond(res,200,{success:true,message:"User role updated to "+role+".",userId,role});
}

async function deleteApprovedUser(req,res,userId) {
  const actor=await authenticate(req,["admin"]);
  if(userId===actor.id) throw httpError(409,"You cannot delete your own account from Admin Panel.");
  const usersApi=new Users(createAdminClient(req));
  const target=await usersApi.get({userId});
  const roles=Array.isArray(target.labels)?target.labels:[];
  if(roles.includes("admin")) throw httpError(403,"Admin accounts cannot be deleted from this panel.");
  if(!roles.some(role=>["reporter","viewer"].includes(role))) throw httpError(404,"Only approved Reporter or Visitor accounts can be deleted.");
  await usersApi.delete({userId});
  return respond(res,200,{success:true,message:"User account permanently deleted. Existing reports and transaction records were kept.",userId});
}

/*
==================================================
ADMIN-APPROVED PASSWORD RECOVERY
==================================================
*/

async function submitPasswordRecovery(req,res) {
  const data=getBody(req);
  const email=clean(data.email).toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>320) {
    throw httpError(400,"Enter a valid registered email address.");
  }
  const db=dbClient(req);
  const existing=await listAllRows(db,TABLES.recovery);
  const pending=existing.find(row=>normalize(row.email)===email && row.status==="pending");
  if(pending) {
    return respond(res,200,{success:true,message:"Your request is already waiting for Administrator approval."});
  }
  await db.createRow({
    databaseId:DATABASE,
    tableId:TABLES.recovery,
    rowId:ID.unique(),
    data:{email,status:"pending",requestedAt:new Date().toISOString()}
  });
  return respond(res,201,{success:true,message:"Password recovery request submitted. Wait for Administrator approval."});
}

async function listPasswordRecoveryRequests(req,res) {
  await authenticate(req,["admin"]);
  const db=dbClient(req);
  const rows=await listAllRows(db,TABLES.recovery);
  rows.sort((a,b)=>String(b.requestedAt||"").localeCompare(String(a.requestedAt||"")));
  return respond(res,200,{success:true,requests:rows.map(row=>({
    id:row.$id,email:row.email,status:row.status,
    requestedAt:row.requestedAt,reviewedAt:row.reviewedAt||null
  }))});
}

async function approvePasswordRecovery(req,res,requestId) {
  const admin=await authenticate(req,["admin"]);
  const db=dbClient(req);
  const row=await db.getRow({databaseId:DATABASE,tableId:TABLES.recovery,rowId:requestId});
  if(row.status!=="pending") throw httpError(409,"This recovery request has already been reviewed.");
  const redirectUrl=process.env.PASSWORD_RECOVERY_REDIRECT_URL;
  if(!redirectUrl) throw httpError(500,"Set PASSWORD_RECOVERY_REDIRECT_URL in the backend function environment variables before approving requests.");
  const client=new Client()
    .setEndpoint(process.env.APPWRITE_ENDPOINT)
    .setProject(process.env.APPWRITE_PROJECT_ID);
  await new Account(client).createRecovery(row.email,redirectUrl);
  const reviewedAt=new Date().toISOString();
  await db.updateRow({
    databaseId:DATABASE,tableId:TABLES.recovery,rowId:requestId,
    data:{status:"approved",reviewedAt:reviewedAt}
  });
  return respond(res,200,{success:true,message:"Appwrite password reset email sent to "+row.email+"."});
}

async function rejectPasswordRecovery(req,res,requestId) {
  const admin=await authenticate(req,["admin"]);
  const db=dbClient(req);
  const row=await db.getRow({databaseId:DATABASE,tableId:TABLES.recovery,rowId:requestId});
  if(row.status!=="pending") throw httpError(409,"This recovery request has already been reviewed.");
  await db.updateRow({
    databaseId:DATABASE,tableId:TABLES.recovery,rowId:requestId,
    data:{status:"rejected",reviewedAt:new Date().toISOString()}
  });
  return respond(res,200,{success:true,message:"Recovery request rejected."});
}

/*
==================================================
MAIN APPWRITE FUNCTION
==================================================
*/

export default async ({
  req,
  res,
  error
}) => {

  try {

    const method =
      String(req.method || "GET")
        .toUpperCase();

    const path =
      req.path || "/";

    /*
    ==========================================
    HEALTH
    ==========================================
    */

    if (
      method === "GET" &&
      (path === "/" || path === "/health")
    ) {

      return respond(res, 200, {

        success: true,

        application:
          "Trims Accessories Management",

        service:
          "Appwrite Backend",

        status:
          "Running"

      });
    }

    /*
    ==========================================
    RUNTIME CHECK
    ==========================================
    */

    if (
      method === "GET" &&
      path === "/runtime-check"
    ) {

      return respond(res, 200, {

        success: true,

        endpointConfigured:
          Boolean(
            process.env.APPWRITE_ENDPOINT
          ),

        projectConfigured:
          Boolean(
            process.env.APPWRITE_PROJECT_ID
          ),

        databaseConfigured:
          Boolean(DATABASE),

        runtimeKeyAvailable:
          Boolean(
            process.env.APPWRITE_API_KEY
          )

      });
    }

    /*
    ==========================================
    DATABASE TEST
    ==========================================
    */

    if (
      method === "GET" &&
      path === "/db-test"
    ) {

      // Require an approved user for this
      // diagnostic endpoint.

      await authenticate(
        req,
        ["admin"]
      );

      const db = dbClient(req);

      const result = await db.get({
        databaseId: DATABASE
      });

      return respond(res, 200, {

        success: true,

        message:
          "Database connection successful",

        databaseId:
          result.$id,

        databaseName:
          result.name

      });
    }


    if (method === "GET" && path === "/admin/pending-users") return await listPendingUsers(req,res);
    if (method === "GET" && path === "/admin/approved-users") return await listApprovedUsers(req,res);
    const approvedRoleMatch=path.match(/^\/admin\/approved-users\/([^/]+)\/role$/);
    if (method === "PUT" && approvedRoleMatch) return await updateApprovedUserRole(req,res,approvedRoleMatch[1]);
    const approvedDeleteMatch=path.match(/^\/admin\/approved-users\/([^/]+)$/);
    if (method === "DELETE" && approvedDeleteMatch) return await deleteApprovedUser(req,res,approvedDeleteMatch[1]);
    const pendingApproveMatch=path.match(/^\/admin\/pending-users\/([^/]+)\/approve$/);
    if (method === "POST" && pendingApproveMatch) return await approvePendingUser(req,res,pendingApproveMatch[1]);
    const pendingRejectMatch=path.match(/^\/admin\/pending-users\/([^/]+)\/reject$/);
    if (method === "POST" && pendingRejectMatch) return await rejectPendingUser(req,res,pendingRejectMatch[1]);
    if (method === "POST" && path === "/password-recovery-requests") return await submitPasswordRecovery(req,res);
    if (method === "GET" && path === "/admin/password-recovery-requests") return await listPasswordRecoveryRequests(req,res);
    const recoveryApproveMatch=path.match(/^\/admin\/password-recovery-requests\/([^/]+)\/approve$/);
    if (method === "POST" && recoveryApproveMatch) return await approvePasswordRecovery(req,res,recoveryApproveMatch[1]);
    const recoveryRejectMatch=path.match(/^\/admin\/password-recovery-requests\/([^/]+)\/reject$/);
    if (method === "POST" && recoveryRejectMatch) return await rejectPasswordRecovery(req,res,recoveryRejectMatch[1]);

    if (method === "GET" && path === "/movements") return await getMovements(req,res);
    if (method === "GET" && path === "/movements/summary") return await getMovementSummaries(req,res);
    const movementBatchMatch = path.match(/^\/movements\/batch\/([^/]+)$/);
    if (method === "GET" && movementBatchMatch) return await getMovements(req,res,null,decodeURIComponent(movementBatchMatch[1]).split(",").filter(Boolean));
    const movementsForPoMatch = path.match(/^\/movements\/po\/([^/]+)$/);
    if (method === "GET" && movementsForPoMatch) return await getMovements(req,res,decodeURIComponent(movementsForPoMatch[1]));
    if (method === "POST" && path === "/movements") return await createMovement(req,res);
    const movementMatch = path.match(/^\/movements\/([^/]+)$/);
    if (method === "PUT" && movementMatch) return await updateMovement(req,res,movementMatch[1]);
    if (method === "DELETE" && movementMatch) return await deleteMovement(req,res,movementMatch[1]);

    /*
    ==========================================
    GET PURCHASE ORDERS
    ==========================================
    */

    if (method === "GET" && path === "/purchase-orders/summary") return await getPurchaseOrderSummaries(req,res);
    const purchaseOrderAuditBatchMatch=path.match(/^\/purchase-orders\/audit-batch\/([^/]+)$/);
    if(method==="GET"&&purchaseOrderAuditBatchMatch)return await getPurchaseOrderAuditBatch(req,res,decodeURIComponent(purchaseOrderAuditBatchMatch[1]).split(",").filter(Boolean));
    const purchaseOrderDetailMatch=path.match(/^\/purchase-orders\/([^/]+)$/);
    if(method==="GET"&&purchaseOrderDetailMatch)return await getPurchaseOrderDetails(req,res,decodeURIComponent(purchaseOrderDetailMatch[1]));
    if (
      method === "GET" &&
      path === "/purchase-orders"
    ) {

      return await getPurchaseOrders(
        req,
        res
      );
    }

    /*
    ==========================================
    POST PURCHASE ORDER
    ==========================================
    */

    if (
      method === "POST" &&
      path === "/purchase-orders"
    ) {

      return await createPurchaseOrder(
        req,
        res,
        error
      );
    }

    /*
    ==========================================
    PUT PURCHASE ORDER
    ==========================================
    */
    /*
==========================================
ADD ITEM TO EXISTING PO
==========================================
*/

const addItemMatch = path.match(
  /^\/purchase-orders\/([^/]+)\/items$/
);

if (
  method === "POST" &&
  addItemMatch
) {

  return await addItemToPurchaseOrder(
    req,
    res,
    addItemMatch[1]
  );
}
    const poDeleteMatch=path.match(/^\/purchase-orders\/([^/]+)$/);
    if(method==="DELETE" && poDeleteMatch) return await deletePurchaseOrder(req,res,poDeleteMatch[1]);

    if (
      method === "PUT" &&
      path.startsWith("/purchase-orders/")
    ) {

      const orderId =
        path.split("/")[2];

      if (!orderId) {

        throw httpError(
          400,
          "Purchase Order ID required."
        );
      }

      return await updatePurchaseOrder(
        req,
        res,
        orderId,
        error
      );
    }

    /*
    ==========================================
    UNKNOWN ENDPOINT
    ==========================================
    */

    return respond(res, 404, {

      success: false,

      message:
        "Endpoint not found."

    });

  } catch (err) {

    const status =
      err.status ||
      (
        err.code === 401 ? 401 :
        err.code === 403 ? 403 :
        err.code === 404 ? 404 :
        err.code === 409 ? 409 :
        500
      );

    /*
    Never log:
    - API keys
    - JWTs
    - Passwords
    - Authorization headers
    */

    error(
      "Backend request failed. Status: " +
      status
    );

    return respond(res, status, {

      success: false,

      message:
        status < 500
          ? err.message
          : "Purchase Order update failed inside the backend.",

      details:
        status >= 500
          ? String(err.message || "No additional error detail.")
          : undefined,

      status

    });

  }
};
