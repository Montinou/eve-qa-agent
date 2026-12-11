import { eveChannel } from "eve/channels/eve";
import { getConfig } from "../lib/config";
import { buildEveAuth } from "../lib/eve-auth";

export default eveChannel({
  auth: buildEveAuth(getConfig()),
});
