CREATE TABLE "chain_alias" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chain_alias_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"exchangeId" integer NOT NULL,
	"label" varchar(255) NOT NULL,
	"chainId" integer NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chain_alias_exchange_label_key" ON "chain_alias" ("exchangeId","label");--> statement-breakpoint
ALTER TABLE "chain_alias" ADD CONSTRAINT "chain_alias_exchangeId_exchange_id_fkey" FOREIGN KEY ("exchangeId") REFERENCES "exchange"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "chain_alias" ADD CONSTRAINT "chain_alias_chainId_chain_id_fkey" FOREIGN KEY ("chainId") REFERENCES "chain"("id") ON DELETE CASCADE ON UPDATE CASCADE;