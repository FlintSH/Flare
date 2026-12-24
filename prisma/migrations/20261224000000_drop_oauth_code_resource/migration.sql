-- Always the MCP endpoint of this instance, which the token endpoint checks itself.
ALTER TABLE "OAuthCode" DROP COLUMN "resource";
