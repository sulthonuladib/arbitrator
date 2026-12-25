CREATE TABLE "app_settings" (
	"id" integer PRIMARY KEY DEFAULT 1,
	"minimumSearchVolume" integer DEFAULT 2000000 NOT NULL,
	"disabledRoutingPairs" jsonb DEFAULT '[]' NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Seed the singleton settings row so reads and first updates always target id 1.
INSERT INTO "app_settings" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING;
