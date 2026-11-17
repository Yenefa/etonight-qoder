// Qoder Sites Function entry. The platform injects ./_qoder/* before deployment and
// supplies QODER_DATABASE in Tenant Secrets; the database client reads it per request.
// Routes and payloads mirror server/main.py so the frontend contract is unchanged.
import { createDatabaseClient, createSiteContext, errorResponse } from "./_qoder/backend.mjs";
import { application } from "./routes.mjs";
import { catalog } from "./catalog.mjs";
import { campuses } from "./campuses.mjs";
import { campaigns } from "./campaigns.mjs";

const handle = application({ db: createDatabaseClient(), catalog, campuses, campaigns });

Deno.serve(async (request) => {
  let context;
  try {
    context = createSiteContext(request);
    return await handle(context.request ?? request);
  } catch (error) {
    return errorResponse(error, context?.requestId);
  }
});