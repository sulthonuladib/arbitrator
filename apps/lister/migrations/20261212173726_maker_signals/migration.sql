CREATE TABLE "price_gap" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "price_gap_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"cmcId" integer NOT NULL,
	"buyExchangeId" integer NOT NULL,
	"sellExchangeId" integer NOT NULL,
	"buyExchangeSymbol" varchar(255) DEFAULT '' NOT NULL,
	"sellExchangeSymbol" varchar(255) DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticker_price" (
	"exchangeId" integer,
	"cmcId" integer,
	"price" double precision NOT NULL,
	"updatedAt" timestamp NOT NULL,
	CONSTRAINT "ticker_price_pkey" PRIMARY KEY("exchangeId","cmcId")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "price_gap_cmcId_buyExchangeId_sellExchangeId_idx" ON "price_gap" ("cmcId","buyExchangeId","sellExchangeId");--> statement-breakpoint
ALTER TABLE "price_gap" ADD CONSTRAINT "price_gap_cmcId_cryptocurrency_cmcId_fkey" FOREIGN KEY ("cmcId") REFERENCES "cryptocurrency"("cmcId");--> statement-breakpoint
ALTER TABLE "price_gap" ADD CONSTRAINT "price_gap_buyExchangeId_exchange_id_fkey" FOREIGN KEY ("buyExchangeId") REFERENCES "exchange"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "price_gap" ADD CONSTRAINT "price_gap_sellExchangeId_exchange_id_fkey" FOREIGN KEY ("sellExchangeId") REFERENCES "exchange"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ticker_price" ADD CONSTRAINT "ticker_price_exchangeId_exchange_id_fkey" FOREIGN KEY ("exchangeId") REFERENCES "exchange"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ticker_price" ADD CONSTRAINT "ticker_price_cmcId_cryptocurrency_cmcId_fkey" FOREIGN KEY ("cmcId") REFERENCES "cryptocurrency"("cmcId");