export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type UserRole = 'admin' | 'technician' | 'customer'

/**
 * Three levels, not five.
 *
 * 'action' means a person must do something or money is at risk. 'urgent' means a
 * customer is waiting right now — currently raised only when the AI agent gives up
 * on a live visitor. Any finer gradation and everything drifts to the top level,
 * which is the same as having no levels at all.
 */
export type NotificationSeverity = 'info' | 'action' | 'urgent'

/**
 * Where a stored coordinate came from. Migration 00019.
 *
 * Stored as TEXT with a CHECK rather than an enum, so adding a provider later does not
 * need an `ALTER TYPE` that cannot run inside a transaction.
 *
 * The distinction is the whole point: 'device_gps' is accurate to tens of metres,
 * 'pincode_centroid' to kilometres. They occupy the same two columns, so without this
 * a technician gets sent confidently to the wrong street.
 */
export type GeoSourceValue = 'device_gps' | 'geocoded' | 'pincode_centroid' | 'manual'

/**
 * What kind of dispatchable unit a `profiles` row is. Migration 00020.
 *
 * `in_house` is on the payroll; `partner` is an outside shop taking a commission. Both
 * are matched and dispatched identically, so onboarding a second vendor is inserting a
 * row rather than building a marketplace.
 *
 * Stored as TEXT with a CHECK rather than adding a value to the `user_role` enum:
 * `ALTER TYPE ... ADD VALUE` cannot be used in the transaction that adds it, and the
 * Supabase SQL editor runs a pasted script as one transaction.
 */
export type UnitKindValue = 'in_house' | 'partner'

/**
 * Who wrote a job message. Migration 00021.
 *
 * TEXT with a CHECK, not an enum, consistent with `unit_kind` — `ALTER TYPE ... ADD
 * VALUE` cannot run in the transaction that adds it. If an 'agent' sender is ever
 * wanted, it is a one-line change.
 */
export type JobMessageSender = 'customer' | 'staff'

/**
 * Lifecycle of a Razorpay payment link. Migration 00023.
 *
 * `created` is the only state a customer can pay from, which is why the tracking page
 * looks for exactly that. Once `paid`, nothing may move it back — Razorpay can send an
 * expiry notice for a link paid at the last moment, and letting that win would make
 * collected money look uncollected.
 */
export type PaymentOrderStatus = 'created' | 'paid' | 'cancelled' | 'expired'

export type JobStatus =
  | 'received'
  | 'diagnosed'
  | 'quoted'
  | 'approved'
  | 'in_repair'
  | 'ready'
  | 'delivered'
  | 'cancelled'

export type InventoryCategory = 'part' | 'refurbished_laptop' | 'accessory'

export type BotState = 'active' | 'paused' | 'escalated'

export type TaxType = 'intra_state' | 'inter_state'

export type PaymentStatus = 'pending' | 'paid' | 'partial' | 'cancelled'

/** Matches the `payment_method` enum. Order and spelling mirror SETUP_PART_B.sql. */
export type PaymentMethod = 'cash' | 'upi' | 'card' | 'netbanking' | 'cheque' | 'credit'

export type LeadStatus = 'new' | 'contacted' | 'qualified' | 'converted' | 'lost'

export type MsgChannel = 'whatsapp' | 'sms' | 'email' | 'in_app'

export type BookingStatus = 'requested' | 'confirmed' | 'converted' | 'cancelled' | 'no_show'

export type ServiceMode = 'walk_in' | 'pickup_drop' | 'on_site'

export type AgentConversationStatus =
  | 'triaging'
  | 'qualified'
  | 'proposed'
  | 'booked'
  | 'escalated'
  | 'abandoned'

export type AgentUrgency = 'routine' | 'soon' | 'urgent' | 'hazard'

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string
          full_name: string
          email: string | null
          phone: string | null
          role: UserRole
          address: string | null
          is_active: boolean
          /*
           * Migration 00020 — field-unit columns.
           *
           * Null `unit_kind` means this row is not dispatchable (a customer, or the
           * owner). Everything below is only meaningful when it is set. See the
           * migration header for why this extends `profiles` rather than introducing a
           * parallel `field_units` table: `repair_jobs.technician_id` already points
           * here, and a second assignment column would be two columns that must never
           * disagree.
           */
          unit_kind: UnitKindValue | null
          base_latitude: number | null
          base_longitude: number | null
          base_pincode: string | null
          service_radius_km: number
          skills: string[]
          handles_on_site: boolean
          handles_pickup: boolean
          max_open_jobs: number
          /** Partners only — a DB CHECK forbids it on an in-house unit. */
          commission_percent: number | null
          /** Available today. Distinct from is_active, which means "still works here". */
          on_duty: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          // Defaults to gen_random_uuid() since migration 00016, so a field unit or
          // customer can be created without supplying one.
          id?: string
          full_name: string
          email?: string | null
          phone?: string | null
          role?: UserRole
          address?: string | null
          is_active?: boolean
          unit_kind?: UnitKindValue | null
          base_latitude?: number | null
          base_longitude?: number | null
          base_pincode?: string | null
          service_radius_km?: number
          skills?: string[]
          handles_on_site?: boolean
          handles_pickup?: boolean
          max_open_jobs?: number
          commission_percent?: number | null
          on_duty?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          full_name?: string
          email?: string | null
          phone?: string | null
          role?: UserRole
          address?: string | null
          is_active?: boolean
          unit_kind?: UnitKindValue | null
          base_latitude?: number | null
          base_longitude?: number | null
          base_pincode?: string | null
          service_radius_km?: number
          skills?: string[]
          handles_on_site?: boolean
          handles_pickup?: boolean
          max_open_jobs?: number
          commission_percent?: number | null
          on_duty?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      inventory_items: {
        Row: {
          id: string
          sku: string
          name: string
          category: InventoryCategory
          brand: string | null
          model: string | null
          cost_price: number
          selling_price: number
          quantity: number
          hsn_sac: string | null
          specifications: Json | null
          is_public: boolean
          condition: string | null
          warranty_months: number | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          sku: string
          name: string
          category: InventoryCategory
          brand?: string | null
          model?: string | null
          cost_price: number
          selling_price: number
          quantity?: number
          hsn_sac?: string | null
          specifications?: Json | null
          is_public?: boolean
          condition?: string | null
          warranty_months?: number | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          sku?: string
          name?: string
          category?: InventoryCategory
          brand?: string | null
          model?: string | null
          cost_price?: number
          selling_price?: number
          quantity?: number
          hsn_sac?: string | null
          specifications?: Json | null
          is_public?: boolean
          condition?: string | null
          warranty_months?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      repair_jobs: {
        Row: {
          id: string
          job_card_number: string
          customer_id: string
          technician_id: string | null
          device_type: string
          device_brand: string
          device_model: string | null
          serial_number: string | null
          reported_fault: string
          diagnosis: string | null
          estimated_cost: number | null
          final_cost: number | null
          status: JobStatus
          received_at: string
          diagnosed_at: string | null
          quoted_at: string | null
          approved_at: string | null
          repair_started_at: string | null
          ready_at: string | null
          delivered_at: string | null
          cancelled_at: string | null
          notes: string | null
          /*
           * Migration 00020 — where the work happens.
           *
           * Deliberately not the customer's `profiles.address`: a billing address is not
           * necessarily where the laptop is, and an on-site visit for an office machine
           * goes to the office. Populated from the originating booking by a trigger.
           */
          service_mode: ServiceMode | null
          service_address: string | null
          service_pincode: string | null
          service_latitude: number | null
          service_longitude: number | null
          service_geo_source: GeoSourceValue | null
          /** Straight-line km from the workshop, maintained by trg_jobs_geo. */
          distance_km: number | null
          /*
           * Migration 00021 — customer tracking link.
           *
           * Only the hash is stored; the raw token is returned once at issue and can
           * never be reproduced, so a database dump does not hand over live links.
           */
          track_token_hash: string | null
          track_token_issued_at: string | null
          track_token_revoked_at: string | null
          /** Migration 00024. Live GPS is visible to the customer only while this is in the future. */
          location_share_until: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          job_card_number?: string
          customer_id: string
          technician_id?: string | null
          service_mode?: ServiceMode | null
          service_address?: string | null
          service_pincode?: string | null
          service_latitude?: number | null
          service_longitude?: number | null
          service_geo_source?: GeoSourceValue | null
          track_token_hash?: string | null
          track_token_issued_at?: string | null
          track_token_revoked_at?: string | null
          location_share_until?: string | null
          device_type: string
          device_brand: string
          device_model?: string | null
          serial_number?: string | null
          reported_fault: string
          diagnosis?: string | null
          estimated_cost?: number | null
          final_cost?: number | null
          status?: JobStatus
          received_at?: string
          diagnosed_at?: string | null
          quoted_at?: string | null
          approved_at?: string | null
          repair_started_at?: string | null
          ready_at?: string | null
          delivered_at?: string | null
          cancelled_at?: string | null
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          job_card_number?: string
          customer_id?: string
          technician_id?: string | null
          device_type?: string
          device_brand?: string
          device_model?: string | null
          serial_number?: string | null
          reported_fault?: string
          diagnosis?: string | null
          estimated_cost?: number | null
          final_cost?: number | null
          status?: JobStatus
          diagnosed_at?: string | null
          quoted_at?: string | null
          approved_at?: string | null
          repair_started_at?: string | null
          ready_at?: string | null
          delivered_at?: string | null
          cancelled_at?: string | null
          notes?: string | null
          location_share_until?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'repair_jobs_customer_id_fkey'
            columns: ['customer_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'repair_jobs_technician_id_fkey'
            columns: ['technician_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      job_parts_allocated: {
        Row: {
          id: string
          job_id: string
          item_id: string
          quantity: number
          /** Selling price when the part was fitted, not today's. */
          unit_price: number
          /**
           * Cost when the part was fitted. Null on rows created before migration
           * 00017, which is why margin reporting counts unknowns separately.
           */
          cost_price: number | null
          allocated_by: string | null
          allocated_at: string
          created_at: string
        }
        Insert: {
          id?: string
          job_id: string
          item_id: string
          quantity: number
          unit_price: number
          cost_price?: number | null
          allocated_by?: string | null
          allocated_at?: string
          created_at?: string
        }
        Update: {
          job_id?: string
          item_id?: string
          quantity?: number
          unit_price?: number
          allocated_by?: string | null
          allocated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'job_parts_allocated_job_id_fkey'
            columns: ['job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'job_parts_allocated_item_id_fkey'
            columns: ['item_id']
            isOneToOne: false
            referencedRelation: 'inventory_items'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'job_parts_allocated_allocated_by_fkey'
            columns: ['allocated_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      invoices: {
        Row: {
          id: string
          invoice_number: string
          customer_id: string
          job_id: string | null
          subtotal: number
          tax_type: TaxType
          cgst: number
          sgst: number
          igst: number
          total: number
          payment_status: PaymentStatus
          pdf_url: string | null
          notes: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          invoice_number?: string
          customer_id: string
          job_id?: string | null
          subtotal: number
          tax_type?: TaxType
          cgst?: number
          sgst?: number
          igst?: number
          total: number
          payment_status?: PaymentStatus
          pdf_url?: string | null
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          invoice_number?: string
          customer_id?: string
          job_id?: string | null
          subtotal?: number
          tax_type?: TaxType
          cgst?: number
          sgst?: number
          igst?: number
          total?: number
          payment_status?: PaymentStatus
          pdf_url?: string | null
          notes?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'invoices_customer_id_fkey'
            columns: ['customer_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'invoices_job_id_fkey'
            columns: ['job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          }
        ]
      }
      invoice_items: {
        Row: {
          id: string
          invoice_id: string
          description: string
          quantity: number
          unit_price: number
          hsn_sac: string | null
          amount: number
          created_at: string
        }
        Insert: {
          id?: string
          invoice_id: string
          description: string
          quantity: number
          unit_price: number
          hsn_sac?: string | null
          amount: number
          created_at?: string
        }
        Update: {
          invoice_id?: string
          description?: string
          quantity?: number
          unit_price?: number
          hsn_sac?: string | null
          amount?: number
        }
        Relationships: [
          {
            foreignKeyName: 'invoice_items_invoice_id_fkey'
            columns: ['invoice_id']
            isOneToOne: false
            referencedRelation: 'invoices'
            referencedColumns: ['id']
          }
        ]
      }
      chat_sessions: {
        Row: {
          id: string
          phone_number: string
          customer_id: string | null
          bot_state: BotState
          last_message_at: string | null
          escalated_at: string | null
          escalation_reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          phone_number: string
          customer_id?: string | null
          bot_state?: BotState
          last_message_at?: string | null
          escalated_at?: string | null
          escalation_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          phone_number?: string
          customer_id?: string | null
          bot_state?: BotState
          last_message_at?: string | null
          escalated_at?: string | null
          escalation_reason?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'chat_sessions_customer_id_fkey'
            columns: ['customer_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      business_assets: {
        Row: {
          id: string
          storage_path: string
          file_name: string
          mime_type: string
          size_bytes: number
          alt_text: string | null
          purpose: string
          created_by: string | null
          created_at: string
        }
        Insert: {
          id?: string
          storage_path: string
          file_name: string
          mime_type: string
          size_bytes: number
          alt_text?: string | null
          purpose?: string
          created_by?: string | null
          created_at?: string
        }
        Update: {
          alt_text?: string | null
          purpose?: string
        }
        Relationships: [
          {
            foreignKeyName: 'business_assets_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      bookings: {
        Row: {
          id: string
          reference: string
          full_name: string
          phone: string
          email: string | null
          service_slug: string | null
          device_type: string
          device_brand: string | null
          device_model: string | null
          issue_summary: string | null
          mode: ServiceMode
          address_line: string | null
          locality: string | null
          pincode: string | null
          city: string
          latitude: number | null
          longitude: number | null
          // Migration 00019. geo_source is what stops a ~2km pincode guess being
          // read as a ~20m device fix; nothing may show a distance without it.
          geo_source: GeoSourceValue | null
          geo_accuracy_m: number | null
          distance_km: number | null
          slot_start: string
          slot_end: string
          status: BookingStatus
          staff_note: string | null
          cancel_reason: string | null
          confirmed_at: string | null
          cancelled_at: string | null
          converted_at: string | null
          converted_job_id: string | null
          lead_id: string | null
          consent_service: boolean
          consent_marketing: boolean
          consent_recorded_at: string | null
          // Timestamped so a withdrawal of marketing consent is evidenced
          // rather than silently overwritten.
          marketing_changed_at: string | null
          source: string
          created_at: string
          updated_at: string
        }
        // Inserts go through the create_booking() RPC so the capacity check and
        // the write happen in one transaction. Kept for completeness.
        Insert: {
          id?: string
          reference?: string
          full_name: string
          phone: string
          email?: string | null
          service_slug?: string | null
          device_type?: string
          device_brand?: string | null
          device_model?: string | null
          issue_summary?: string | null
          mode?: ServiceMode
          address_line?: string | null
          locality?: string | null
          pincode?: string | null
          city?: string
          latitude?: number | null
          longitude?: number | null
          slot_start: string
          slot_end: string
          status?: BookingStatus
          staff_note?: string | null
          cancel_reason?: string | null
          lead_id?: string | null
          consent_service: boolean
          consent_marketing?: boolean
          consent_recorded_at?: string | null
          source?: string
        }
        Update: {
          staff_note?: string | null
          cancel_reason?: string | null
          slot_start?: string
          slot_end?: string
          status?: BookingStatus
          converted_job_id?: string | null
          lead_id?: string | null
          consent_marketing?: boolean
          marketing_changed_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'bookings_converted_job_id_fkey'
            columns: ['converted_job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'bookings_lead_id_fkey'
            columns: ['lead_id']
            isOneToOne: false
            referencedRelation: 'leads'
            referencedColumns: ['id']
          }
        ]
      }
      service_pincodes: {
        Row: {
          pincode: string
          area_name: string
          supports_pickup: boolean
          supports_on_site: boolean
          pickup_fee: number
          is_active: boolean
          // Migration 00019. Seeded approximately, then refined from real device
          // fixes; centroid_samples says how many observations back it.
          latitude: number | null
          longitude: number | null
          centroid_samples: number
          created_at: string
          updated_at: string
        }
        Insert: {
          pincode: string
          area_name: string
          supports_pickup?: boolean
          supports_on_site?: boolean
          pickup_fee?: number
          is_active?: boolean
          latitude?: number | null
          longitude?: number | null
          centroid_samples?: number
        }
        Update: {
          area_name?: string
          supports_pickup?: boolean
          supports_on_site?: boolean
          pickup_fee?: number
          is_active?: boolean
          latitude?: number | null
          longitude?: number | null
          centroid_samples?: number
          updated_at?: string
        }
        Relationships: []
      }
      booking_capacity: {
        Row: {
          mode: ServiceMode
          max_per_slot: number
          updated_at: string
        }
        Insert: {
          mode: ServiceMode
          max_per_slot?: number
        }
        Update: {
          max_per_slot?: number
          updated_at?: string
        }
        Relationships: []
      }
      payments: {
        Row: {
          id: string
          invoice_id: string | null
          job_id: string | null
          amount: number
          method: PaymentMethod
          /** UPI UTR, cheque number, card auth code. */
          reference: string | null
          is_deposit: boolean
          received_by: string | null
          received_at: string
          notes: string | null
          /*
           * Migration 00023. The gateway's own payment id, UNIQUE and nullable.
           *
           * This is what makes double-crediting a replayed Razorpay webhook impossible
           * at the database level rather than merely unlikely at the application level.
           * Null for cash, cheque and UPI-intent payments, which have no gateway id.
           */
          gateway_payment_id: string | null
        }
        // Rows are written through record_invoice_payment() or settle_payment_order() so
        // the invoice status is recomputed in the same transaction. Listed for completeness.
        Insert: {
          id?: string
          invoice_id?: string | null
          job_id?: string | null
          amount: number
          method: PaymentMethod
          reference?: string | null
          is_deposit?: boolean
          received_by?: string | null
          received_at?: string
          notes?: string | null
          gateway_payment_id?: string | null
        }
        Update: {
          reference?: string | null
          notes?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'payments_invoice_id_fkey'
            columns: ['invoice_id']
            isOneToOne: false
            referencedRelation: 'invoices'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'payments_job_id_fkey'
            columns: ['job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          }
        ]
      }
      agent_conversations: {
        Row: {
          id: string
          // Only the hash is stored; the plaintext token is returned once, at
          // creation, and never again.
          client_token_hash: string
          language: string
          status: AgentConversationStatus
          device_type: string | null
          device_brand: string | null
          device_model: string | null
          symptom_summary: string | null
          urgency: AgentUrgency | null
          matched_service_slug: string | null
          quoted_min: number | null
          quoted_max: number | null
          preferred_mode: ServiceMode | null
          pincode: string | null
          contact_name: string | null
          contact_phone: string | null
          consent_contact: boolean
          escalation_reason: string | null
          lead_id: string | null
          booking_id: string | null
          turn_count: number
          last_activity_at: string
          created_at: string
          updated_at: string
        }
        // Rows are created by start_agent_conversation() so the token is
        // generated server-side. Listed for completeness.
        Insert: {
          id?: string
          client_token_hash: string
          language?: string
          status?: AgentConversationStatus
        }
        Update: {
          status?: AgentConversationStatus
          device_type?: string | null
          device_brand?: string | null
          device_model?: string | null
          symptom_summary?: string | null
          urgency?: AgentUrgency | null
          matched_service_slug?: string | null
          quoted_min?: number | null
          quoted_max?: number | null
          preferred_mode?: ServiceMode | null
          pincode?: string | null
          contact_name?: string | null
          contact_phone?: string | null
          consent_contact?: boolean
          escalation_reason?: string | null
          lead_id?: string | null
          booking_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'agent_conversations_lead_id_fkey'
            columns: ['lead_id']
            isOneToOne: false
            referencedRelation: 'leads'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'agent_conversations_booking_id_fkey'
            columns: ['booking_id']
            isOneToOne: false
            referencedRelation: 'bookings'
            referencedColumns: ['id']
          }
        ]
      }
      agent_messages: {
        Row: {
          id: string
          conversation_id: string
          role: string
          content: string
          created_at: string
        }
        Insert: {
          id?: string
          conversation_id: string
          role: string
          content: string
          created_at?: string
        }
        Update: {
          content?: string
        }
        Relationships: [
          {
            foreignKeyName: 'agent_messages_conversation_id_fkey'
            columns: ['conversation_id']
            isOneToOne: false
            referencedRelation: 'agent_conversations'
            referencedColumns: ['id']
          }
        ]
      }
      public_agent_offers: {
        Row: {
          id: string
          title: string
          summary: string
          price_note: string | null
          image_url: string | null
          image_path: string | null
          payment_url: string | null
          service_slug: string | null
          cta_label: string
          is_active: boolean
          sort_order: number
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          title: string
          summary: string
          price_note?: string | null
          image_url?: string | null
          image_path?: string | null
          payment_url?: string | null
          service_slug?: string | null
          cta_label?: string
          is_active?: boolean
          sort_order?: number
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          title?: string
          summary?: string
          price_note?: string | null
          image_url?: string | null
          image_path?: string | null
          payment_url?: string | null
          service_slug?: string | null
          cta_label?: string
          is_active?: boolean
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'public_agent_offers_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      webhook_events: {
        Row: {
          id: string
          provider: string
          provider_event_id: string
          event_type: string
          received_at: string
          processed_at: string | null
          processing_error: string | null
          payload: Json
        }
        Insert: {
          id?: string
          provider?: string
          provider_event_id: string
          event_type: string
          received_at?: string
          processed_at?: string | null
          processing_error?: string | null
          payload: Json
        }
        Update: {
          processed_at?: string | null
          processing_error?: string | null
        }
        Relationships: []
      }
      chat_messages: {
        Row: {
          id: string
          session_id: string
          provider_message_id: string
          direction: 'inbound' | 'outbound'
          message_type: string | null
          body: string | null
          metadata: Json | null
          received_at: string
        }
        Insert: {
          id?: string
          session_id: string
          provider_message_id: string
          direction: 'inbound' | 'outbound'
          message_type?: string | null
          body?: string | null
          metadata?: Json | null
          received_at?: string
        }
        Update: {
          message_type?: string | null
          body?: string | null
          metadata?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: 'chat_messages_session_id_fkey'
            columns: ['session_id']
            isOneToOne: false
            referencedRelation: 'chat_sessions'
            referencedColumns: ['id']
          }
        ]
      }
      // Added by hand so the estimator lead-capture action compiles.
      // `npm run gen:types` will supersede this along with the other 22 tables
      // from SETUP_PART_B.sql once that migration has been applied.
      leads: {
        Row: {
          id: string
          full_name: string | null
          phone: string
          email: string | null
          city: string | null
          locality: string | null
          device_type: string | null
          brand: string | null
          issue_summary: string | null
          service_interest: string | null
          estimated_value: number | null
          source: string | null
          channel: MsgChannel | null
          status: LeadStatus
          assigned_to: string | null
          converted_customer_id: string | null
          converted_job_id: string | null
          lost_reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          full_name?: string | null
          phone: string
          email?: string | null
          city?: string | null
          locality?: string | null
          device_type?: string | null
          brand?: string | null
          issue_summary?: string | null
          service_interest?: string | null
          estimated_value?: number | null
          source?: string | null
          channel?: MsgChannel | null
          status?: LeadStatus
          assigned_to?: string | null
          converted_customer_id?: string | null
          converted_job_id?: string | null
          lost_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          full_name?: string | null
          phone?: string
          email?: string | null
          city?: string | null
          locality?: string | null
          device_type?: string | null
          brand?: string | null
          issue_summary?: string | null
          service_interest?: string | null
          estimated_value?: number | null
          source?: string | null
          channel?: MsgChannel | null
          status?: LeadStatus
          assigned_to?: string | null
          converted_customer_id?: string | null
          converted_job_id?: string | null
          lost_reason?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'leads_assigned_to_fkey'
            columns: ['assigned_to']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      /*
       * Migration 00023. One row per Razorpay payment link.
       *
       * RLS on with no policies: `short_url` is a live instruction to pay a real amount,
       * and the row ties it to a customer's job. Reached only through a function that has
       * established who is asking, or through the job's tracking token.
       */
      payment_orders: {
        Row: {
          id: string
          invoice_id: string
          job_id: string | null
          /** Razorpay's payment link id, e.g. plink_ABC123. Unique. */
          gateway_link_id: string
          short_url: string
          /** Paise, as an integer. Money never passes through a float. */
          amount_paise: number
          status: PaymentOrderStatus
          /** The exact Razorpay method string — wider than our payment_method enum. */
          gateway_method: string | null
          gateway_payment_id: string | null
          created_by: string | null
          created_at: string
          paid_at: string | null
          closed_at: string | null
        }
        Insert: {
          id?: string
          invoice_id: string
          job_id?: string | null
          gateway_link_id: string
          short_url: string
          amount_paise: number
          status?: PaymentOrderStatus
          gateway_method?: string | null
          gateway_payment_id?: string | null
          created_by?: string | null
          created_at?: string
          paid_at?: string | null
          closed_at?: string | null
        }
        Update: {
          status?: PaymentOrderStatus
          gateway_method?: string | null
          gateway_payment_id?: string | null
          paid_at?: string | null
          closed_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'payment_orders_invoice_id_fkey'
            columns: ['invoice_id']
            isOneToOne: false
            referencedRelation: 'invoices'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'payment_orders_job_id_fkey'
            columns: ['job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          }
        ]
      }
      // Migration 00019. RLS on with no policies: a row maps a customer's street
      // address to coordinates. `found: false` records a genuine miss so the same
      // dead address is not looked up again on a free, donated service.
      geocode_cache: {
        Row: {
          query_key: string
          latitude: number | null
          longitude: number | null
          display_name: string | null
          found: boolean
          provider: string
          hit_count: number
          created_at: string
          last_used_at: string
        }
        Insert: {
          query_key: string
          latitude?: number | null
          longitude?: number | null
          display_name?: string | null
          found?: boolean
          provider?: string
          hit_count?: number
          created_at?: string
          last_used_at?: string
        }
        Update: {
          hit_count?: number
          last_used_at?: string
        }
        Relationships: []
      }
      // Migration 00024. Technician GPS pings. Customer access is only through
      // location_by_token, which returns one current point while sharing is live.
      job_location_pings: {
        Row: {
          id: string
          job_id: string
          latitude: number
          longitude: number
          accuracy_metres: number | null
          recorded_by: string | null
          created_at: string
        }
        Insert: {
          id?: string
          job_id: string
          latitude: number
          longitude: number
          accuracy_metres?: number | null
          recorded_by?: string | null
          created_at?: string
        }
        Update: {
          accuracy_metres?: number | null
        }
        Relationships: [
          {
            foreignKeyName: 'job_location_pings_job_id_fkey'
            columns: ['job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          }
        ]
      }
      // Migration 00021. RLS on with no policies: a thread quotes a customer and
      // discusses their bill. Customer access is only ever through the token RPCs,
      // which return a curated subset — never a table read.
      job_messages: {
        Row: {
          id: string
          job_id: string
          sender: JobMessageSender
          author_id: string | null
          body: string
          read_at: string | null
          created_at: string
        }
        Insert: {
          id?: string
          job_id: string
          sender: JobMessageSender
          author_id?: string | null
          body: string
          read_at?: string | null
          created_at?: string
        }
        Update: {
          read_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'job_messages_job_id_fkey'
            columns: ['job_id']
            isOneToOne: false
            referencedRelation: 'repair_jobs'
            referencedColumns: ['id']
          }
        ]
      }
      // Migration 00018. RLS is enabled with no policies: bodies quote customer
      // names and amounts, so only service_role may read them.
      notifications: {
        Row: {
          id: string
          kind: string
          severity: NotificationSeverity
          title: string
          body: string | null
          href: string | null
          entity_table: string | null
          entity_id: string | null
          dedupe_key: string | null
          read_at: string | null
          created_at: string
        }
        Insert: {
          id?: string
          kind: string
          severity?: NotificationSeverity
          title: string
          body?: string | null
          href?: string | null
          entity_table?: string | null
          entity_id?: string | null
          dedupe_key?: string | null
          read_at?: string | null
          created_at?: string
        }
        Update: {
          read_at?: string | null
        }
        Relationships: []
      }
      // Dormant until a VAPID key pair exists; the table is written to from the
      // first deploy so devices do not have to be re-enrolled later.
      push_subscriptions: {
        Row: {
          id: string
          endpoint: string
          p256dh: string
          auth: string
          user_id: string | null
          user_agent: string | null
          failed_at: string | null
          created_at: string
          last_used_at: string | null
        }
        Insert: {
          id?: string
          endpoint: string
          p256dh: string
          auth: string
          user_id?: string | null
          user_agent?: string | null
          failed_at?: string | null
          created_at?: string
          last_used_at?: string | null
        }
        Update: {
          failed_at?: string | null
          last_used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'push_subscriptions_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      /* -------------------------------------------- Razorpay, migration 00023 */

      /*
       * Credits a gateway payment against its invoice, exactly once.
       *
       * Returns `{ok, duplicate}` — `duplicate: true` means an earlier delivery of the
       * same webhook already credited it, which is a success, not a failure. Amount is in
       * paise because that is what Razorpay speaks; the conversion to rupees happens once,
       * in SQL, as exact NUMERIC division.
       */
      settle_payment_order: {
        Args: {
          p_gateway_link_id: string
          p_gateway_payment_id: string
          p_amount_paise: number
          p_gateway_method?: string | null
        }
        Returns: Json
      }
      // Marks a link cancelled or expired. Never touches one already paid.
      close_payment_order: {
        Args: { p_gateway_link_id: string; p_status: 'cancelled' | 'expired' }
        Returns: Json
      }
      /*
       * The live pay link for a job, reachable with a tracking token.
       *
       * Granted to anon because the token is the credential, exactly as in 00021. Returns
       * only a URL and an amount — never an invoice id, never another job.
       */
      payment_link_by_token: {
        Args: { p_token: string }
        Returns: Json
      }
      ping_job_location: {
        Args: {
          p_job_id: string
          p_latitude: number
          p_longitude: number
          p_accuracy_metres?: number | null
          p_recorded_by?: string | null
        }
        Returns: Json
      }
      stop_job_location_share: {
        Args: { p_job_id: string }
        Returns: Json
      }
      location_by_token: {
        Args: { p_token: string }
        Returns: Json
      }
      request_callback_by_token: {
        Args: { p_token: string }
        Returns: Json
      }
      latest_payment_order: {
        Args: { p_invoice_id: string }
        Returns: Array<{
          order_id: string
          gateway_link_id: string
          short_url: string
          amount: number
          status: PaymentOrderStatus
          gateway_method: string | null
          created_at: string
          paid_at: string | null
        }>
      }

      /* ------------------------------------------- field units, migration 00020 */

      /* ---------------------------------------- job tracking, migration 00021 */

      // Issues or rotates a tracking link. Returns the raw token exactly once; only
      // its hash is stored, so a rotation makes every prior URL permanently dead.
      issue_job_track_token: {
        Args: { p_job_id: string }
        Returns: Json
      }
      revoke_job_track_token: {
        Args: { p_job_id: string }
        Returns: Json
      }
      // Callable with the anon key: the token IS the credential. Returns a curated,
      // customer-safe subset — never staff notes, never a technician's phone.
      resolve_job_by_token: {
        Args: { p_token: string }
        Returns: Json
      }
      // VOLATILE: opening the thread marks the staff side read in the same call, so a
      // closed tab cannot leave a read receipt un-sent.
      job_thread_by_token: {
        Args: { p_token: string }
        Returns: Json
      }
      post_job_message_by_token: {
        Args: { p_token: string; p_body: string }
        Returns: Json
      }
      post_job_message_as_staff: {
        Args: { p_job_id: string; p_author_id: string | null; p_body: string }
        Returns: Json
      }
      // Retention: clears threads and links for long-cancelled jobs.
      purge_stale_job_threads: {
        Args: { p_days?: number }
        Returns: number
      }

      /*
       * Who could take this job, best first.
       *
       * Deliberately does NOT filter unsuitable units out. Every candidate comes back
       * with a boolean per constraint and a `blocker` sentence, because a list narrowed
       * to perfect matches is empty on a busy Saturday — and "nobody available" is a
       * worse answer than "these three, here is the compromise".
       */
      nearest_field_units: {
        Args: {
          p_latitude?: number | null
          p_longitude?: number | null
          p_mode?: ServiceMode | null
          p_skill?: string | null
          p_limit?: number
        }
        Returns: Array<{
          unit_id: string
          full_name: string
          unit_kind: UnitKindValue
          phone: string | null
          base_pincode: string | null
          commission_percent: number | null
          skills: string[]
          distance_km: number | null
          service_radius_km: number
          open_jobs: number
          max_open_jobs: number
          on_duty: boolean
          has_base: boolean
          /** Null when it could not be tested — not the same as false. */
          within_radius: boolean | null
          handles_mode: boolean
          has_skill: boolean
          has_capacity: boolean
          eligible: boolean
          blocker: string | null
        }>
      }
      // Every field unit with live workload counted from repair_jobs, not a stored
      // counter that could drift.
      field_unit_roster: {
        Args: Record<string, never>
        Returns: Array<{
          unit_id: string
          full_name: string
          unit_kind: UnitKindValue
          phone: string | null
          email: string | null
          base_pincode: string | null
          base_latitude: number | null
          base_longitude: number | null
          service_radius_km: number
          skills: string[]
          handles_on_site: boolean
          handles_pickup: boolean
          commission_percent: number | null
          max_open_jobs: number
          on_duty: boolean
          is_active: boolean
          open_jobs: number
          jobs_delivered: number
          distance_from_shop_km: number | null
        }>
      }
      // Locks the unit row so two dispatchers cannot claim the last slot at once.
      // Refuses on off-duty or at-capacity unless p_force; never on inactive.
      assign_job_to_unit: {
        Args: { p_job_id: string; p_unit_id: string; p_force?: boolean }
        Returns: Json
      }
      // Today's availability. Does not unassign anything — it reports how many open
      // jobs are still theirs so work cannot quietly go dark.
      set_unit_duty: {
        Args: { p_unit_id: string; p_on_duty: boolean }
        Returns: Json
      }

      /* -------------------------------------------- geolocation, migration 00019 */

      // Straight-line km. Road distance is longer — treat as a lower bound.
      haversine_km: {
        Args: { p_lat1: number; p_lon1: number; p_lat2: number; p_lon2: number }
        Returns: number | null
      }
      // The workshop's coordinates, in one place, so a move is a one-line change.
      workshop_origin: {
        Args: Record<string, never>
        Returns: Array<{ latitude: number; longitude: number }>
      }
      // Coverage, distance and provenance for an address. JSONB so a field can be
      // added later without every caller changing.
      resolve_service_location: {
        Args: {
          p_pincode: string
          p_latitude?: number | null
          p_longitude?: number | null
          p_accuracy_m?: number | null
        }
        Returns: Json
      }
      // Attaches a device fix to a booking that already exists, which is what makes
      // "a geolocation failure cannot fail a booking" structural rather than hoped for.
      set_booking_location: {
        Args: {
          p_reference: string
          p_latitude: number
          p_longitude: number
          p_accuracy_m?: number | null
        }
        Returns: Json
      }
      // Folds an observed fix into a pincode centroid. Rejects fixes worse than
      // 100m, and anything over 8km out — that is a mistyped pincode, not an edge case.
      refine_pincode_centroid: {
        Args: { p_pincode: string; p_latitude: number; p_longitude: number; p_accuracy_m: number | null }
        Returns: boolean
      }
      // Today's doorstep visits, furthest first — the furthest job decides whether a
      // run is worth making.
      field_visits_for_day: {
        Args: { p_day?: string | null }
        Returns: Array<{
          booking_id: string
          reference: string
          full_name: string
          phone: string
          mode: ServiceMode
          status: BookingStatus
          address_line: string | null
          locality: string | null
          pincode: string | null
          latitude: number | null
          longitude: number | null
          geo_source: GeoSourceValue | null
          distance_km: number | null
          slot_start: string
        }>
      }

      // Migration 00018. Returns null when dedupe_key already existed, which is
      // how a retried webhook is stopped from buzzing the owner twice.
      create_notification: {
        Args: {
          p_kind: string
          p_title: string
          p_body?: string | null
          p_href?: string | null
          p_severity?: NotificationSeverity
          p_entity_table?: string | null
          p_entity_id?: string | null
          p_dedupe_key?: string | null
        }
        Returns: string | null
      }
      unread_notification_count: {
        Args: Record<string, never>
        Returns: number
      }
      // Null ids means "mark everything read". Returns the row count so the badge
      // can be corrected from the truth rather than an optimistic guess.
      mark_notifications_read: {
        Args: { p_ids?: string[] | null }
        Returns: number
      }
      // Deducts stock and records the allocation in one locked transaction.
      // RAISEs on insufficient stock or a job that has not been approved yet;
      // those messages are staff-facing and surfaced verbatim.
      allocate_part_to_job: {
        Args: {
          p_job_id: string
          p_item_id: string
          p_quantity: number
          p_allocated_by: string | null
        }
        Returns: string
      }
      // Puts stock back and removes the allocation. Refuses once the device has
      // been delivered. Returns { ok, returned, item_id } or { ok: false, error }.
      return_part_from_job: {
        Args: { p_allocation_id: string }
        Returns: Json
      }
      // Totals for one job. `parts_cost` sums only rows with a known cost and
      // `unknown_cost_lines` reports the rest, so margin is never overstated.
      job_parts_summary: {
        Args: { p_job_id: string }
        Returns: Array<{
          line_count: number
          total_units: number
          parts_revenue: number
          parts_cost: number
          unknown_cost_lines: number
        }>
      }
      // Which jobs consumed an item's units, so a stock count can be reconciled.
      item_allocation_history: {
        Args: { p_item_id: string; p_limit?: number }
        Returns: Array<{
          allocation_id: string
          job_id: string
          job_card_number: string
          quantity: number
          unit_price: number
          allocated_at: string
          job_status: JobStatus
        }>
      }
      transition_job_status: {
        Args: {
          p_job_id: string
          p_new_status: JobStatus
          // Null when the owner is signed in with the console access code
          // rather than a provisioned Supabase staff account.
          p_user_id: string | null
        }
        Returns: boolean
      }
      // Inserts the payment and derives invoices.payment_status from the sum, in
      // one locked transaction. Returns
      // { ok, payment_id, status, paid, total, balance } or { ok: false, error }.
      record_invoice_payment: {
        Args: {
          p_invoice_id: string
          p_amount: number
          p_method: PaymentMethod
          p_reference?: string | null
          p_notes?: string | null
          p_received_by?: string | null
        }
        Returns: Json
      }
      // Removes a payment recorded in error and recomputes the invoice.
      delete_invoice_payment: {
        Args: { p_payment_id: string }
        Returns: Json
      }
      recompute_invoice_payment_status: {
        Args: { p_invoice_id: string }
        Returns: PaymentStatus | null
      }
      // Sum of remaining balances across pending and partial invoices. Computed
      // in SQL so it cannot truncate at an application page boundary.
      outstanding_invoice_total: {
        Args: Record<PropertyKey, never>
        Returns: Array<{ invoice_count: number; outstanding: number }>
      }
      generate_invoice_number: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      consume_public_agent_rate_limit: {
        Args: {
          p_key_hash: string
          p_max_requests?: number
        }
        Returns: boolean
      }
      // Capacity check and insert in one transaction, guarded by an advisory
      // lock on the contested window. Returns { ok, id, reference, duplicate }
      // or { ok: false, error }.
      create_booking: {
        Args: { payload: Json }
        Returns: Json
      }
      transition_booking_status: {
        Args: {
          p_booking_id: string
          p_new_status: BookingStatus
          p_reason?: string | null
        }
        Returns: boolean
      }
      booking_slot_usage: {
        Args: {
          p_mode: ServiceMode
          p_from: string
          p_to: string
        }
        Returns: Array<{ slot_start: string; taken: number }>
      }
      // Moves an open booking, re-checking capacity under the same advisory
      // lock create_booking uses. Returns { ok } or { ok: false, error }.
      reschedule_booking: {
        Args: {
          p_booking_id: string
          p_slot_start: string
          p_slot_end: string
        }
        Returns: Json
      }
      // Booking to repair job in one transaction, so a double-click cannot
      // create two jobs. Returns { ok, job_id, job_card_number, already }
      // or { ok: false, error }.
      convert_booking_to_job: {
        Args: { p_booking_id: string }
        Returns: Json
      }
      // DPDP retention sweep. Returns the number of rows anonymised.
      anonymise_stale_bookings: {
        Args: { p_days?: number }
        Returns: number
      }
      // Bare last-10-digits form used as the canonical phone shape.
      canonical_mobile: {
        Args: { p_raw: string }
        Returns: string
      }
      // Finds a customer by canonical phone or creates one, serialised on the
      // number so two staff cannot both create the same walk-in.
      // Returns { ok, id, created, phone } or { ok: false, error }.
      upsert_customer: {
        Args: {
          p_full_name: string
          p_phone: string
          p_email?: string | null
          p_address?: string | null
        }
        Returns: Json
      }
      // A customer's history in one query, so the console does not fetch every
      // job and invoice just to add up two numbers.
      customer_summary: {
        Args: { p_customer_id: string }
        Returns: Array<{
          job_count: number
          open_job_count: number
          invoice_count: number
          lifetime_billed: number
          outstanding: number
          last_seen: string | null
        }>
      }
      // Issues a conversation and returns its one-time token:
      // { ok, id, token }. The token is not recoverable afterwards.
      start_agent_conversation: {
        Args: { p_language?: string }
        Returns: Json
      }
      // Returns the conversation id when the token matches, else null.
      verify_agent_conversation: {
        Args: { p_id: string; p_token: string }
        Returns: string | null
      }
      // DPDP sweep for unconverted agent conversations. Returns rows anonymised.
      anonymise_stale_agent_conversations: {
        Args: { p_days?: number }
        Returns: number
      }
    }
    Enums: {
      user_role: UserRole
      job_status: JobStatus
      inventory_category: InventoryCategory
      bot_state: BotState
      tax_type: TaxType
      payment_status: PaymentStatus
      lead_status: LeadStatus
      msg_channel: MsgChannel
      booking_status: BookingStatus
      service_mode: ServiceMode
      agent_conversation_status: AgentConversationStatus
      agent_urgency: AgentUrgency
      payment_method: PaymentMethod
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}
