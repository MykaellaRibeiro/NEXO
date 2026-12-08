export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      agent_preview_uso: {
        Row: {
          chamadas: number
          janela: string
          tenant_id: string
        }
        Insert: {
          chamadas?: number
          janela: string
          tenant_id: string
        }
        Update: {
          chamadas?: number
          janela?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_preview_uso_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_insights: {
        Row: {
          amostra: number
          batch_id: string | null
          conversas: Json
          created_at: string
          created_by: string | null
          custo_usd: number
          descartados: number
          erro: string | null
          finished_at: string | null
          id: string
          insights: Json
          metricas: Json
          modelo: string | null
          period_from: string
          period_to: string
          status: string
          tenant_id: string
          tokens_entrada: number | null
          tokens_saida: number | null
          trigger: string
        }
        Insert: {
          amostra?: number
          batch_id?: string | null
          conversas?: Json
          created_at?: string
          created_by?: string | null
          custo_usd?: number
          descartados?: number
          erro?: string | null
          finished_at?: string | null
          id?: string
          insights?: Json
          metricas?: Json
          modelo?: string | null
          period_from: string
          period_to: string
          status?: string
          tenant_id: string
          tokens_entrada?: number | null
          tokens_saida?: number | null
          trigger: string
        }
        Update: {
          amostra?: number
          batch_id?: string | null
          conversas?: Json
          created_at?: string
          created_by?: string | null
          custo_usd?: number
          descartados?: number
          erro?: string | null
          finished_at?: string | null
          id?: string
          insights?: Json
          metricas?: Json
          modelo?: string | null
          period_from?: string
          period_to?: string
          status?: string
          tenant_id?: string
          tokens_entrada?: number | null
          tokens_saida?: number | null
          trigger?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_insights_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_usage: {
        Row: {
          created_at: string
          custo_usd: number | null
          fornecedor: string
          funcao: string
          id: string
          modelo: string
          segundos_audio: number | null
          tenant_id: string
          tokens_cache_escrita: number | null
          tokens_cache_leitura: number | null
          tokens_entrada: number | null
          tokens_saida: number | null
        }
        Insert: {
          created_at?: string
          custo_usd?: number | null
          fornecedor: string
          funcao: string
          id?: string
          modelo: string
          segundos_audio?: number | null
          tenant_id: string
          tokens_cache_escrita?: number | null
          tokens_cache_leitura?: number | null
          tokens_entrada?: number | null
          tokens_saida?: number | null
        }
        Update: {
          created_at?: string
          custo_usd?: number | null
          fornecedor?: string
          funcao?: string
          id?: string
          modelo?: string
          segundos_audio?: number | null
          tenant_id?: string
          tokens_cache_escrita?: number | null
          tokens_cache_leitura?: number | null
          tokens_entrada?: number | null
          tokens_saida?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "ai_usage_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      appointments: {
        Row: {
          attendees: string[] | null
          contact_id: string | null
          created_at: string
          date: string
          description: string | null
          duration: number
          id: string
          meeting_url: string | null
          metadata: Json | null
          status: string | null
          tenant_id: string | null
          time: string
          title: string
          type: Database["public"]["Enums"]["appointment_type"]
          updated_at: string
          user_id: string
        }
        Insert: {
          attendees?: string[] | null
          contact_id?: string | null
          created_at?: string
          date: string
          description?: string | null
          duration?: number
          id?: string
          meeting_url?: string | null
          metadata?: Json | null
          status?: string | null
          tenant_id?: string | null
          time: string
          title: string
          type?: Database["public"]["Enums"]["appointment_type"]
          updated_at?: string
          user_id: string
        }
        Update: {
          attendees?: string[] | null
          contact_id?: string | null
          created_at?: string
          date?: string
          description?: string | null
          duration?: number
          id?: string
          meeting_url?: string | null
          metadata?: Json | null
          status?: string | null
          tenant_id?: string | null
          time?: string
          title?: string
          type?: Database["public"]["Enums"]["appointment_type"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointments_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts_with_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_sources: {
        Row: {
          auth_header_name: string | null
          auth_header_value: string | null
          enabled: boolean
          field_map: Json
          format: string
          id: string
          items_path: string
          last_sync_at: string | null
          last_sync_count: number | null
          last_sync_error: string | null
          last_sync_status: string
          next_sync_at: string | null
          source_url: string
          sync_every_minutes: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          auth_header_name?: string | null
          auth_header_value?: string | null
          enabled?: boolean
          field_map: Json
          format?: string
          id?: string
          items_path?: string
          last_sync_at?: string | null
          last_sync_count?: number | null
          last_sync_error?: string | null
          last_sync_status?: string
          next_sync_at?: string | null
          source_url: string
          sync_every_minutes?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          auth_header_name?: string | null
          auth_header_value?: string | null
          enabled?: boolean
          field_map?: Json
          format?: string
          id?: string
          items_path?: string
          last_sync_at?: string | null
          last_sync_count?: number | null
          last_sync_error?: string | null
          last_sync_status?: string
          next_sync_at?: string | null
          source_url?: string
          sync_every_minutes?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "catalog_sources_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_sync_runs: {
        Row: {
          error_message: string | null
          finished_at: string | null
          http_status: number | null
          id: string
          items_deactivated: number | null
          items_received: number | null
          items_upserted: number | null
          started_at: string
          status: string
          tenant_id: string
          triggered_by: string
        }
        Insert: {
          error_message?: string | null
          finished_at?: string | null
          http_status?: number | null
          id?: string
          items_deactivated?: number | null
          items_received?: number | null
          items_upserted?: number | null
          started_at?: string
          status?: string
          tenant_id: string
          triggered_by: string
        }
        Update: {
          error_message?: string | null
          finished_at?: string | null
          http_status?: number | null
          id?: string
          items_deactivated?: number | null
          items_received?: number | null
          items_upserted?: number | null
          started_at?: string
          status?: string
          tenant_id?: string
          triggered_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "catalog_sync_runs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          blocked_at: string | null
          blocked_reason: string | null
          business_type: string | null
          call_name: string | null
          city: string | null
          client_memory: Json | null
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          email: string | null
          employee_count_range: string | null
          first_contact_date: string
          followup_recovered_at: string | null
          id: string
          is_blocked: boolean | null
          is_business: boolean | null
          last_activity: string
          lead_capture_code_id: string | null
          marketing_investment_range: string | null
          monthly_revenue_range: string | null
          name: string | null
          nome_agenda: string | null
          nome_agenda_em: string | null
          phone_number: string
          profile_picture_url: string | null
          source: string | null
          state: string | null
          tags: string[] | null
          tenant_id: string | null
          tracking_link_id: string | null
          updated_at: string
          user_id: string
          whatsapp_id: string | null
          whatsapp_lid: string | null
        }
        Insert: {
          blocked_at?: string | null
          blocked_reason?: string | null
          business_type?: string | null
          call_name?: string | null
          city?: string | null
          client_memory?: Json | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          email?: string | null
          employee_count_range?: string | null
          first_contact_date?: string
          followup_recovered_at?: string | null
          id?: string
          is_blocked?: boolean | null
          is_business?: boolean | null
          last_activity?: string
          lead_capture_code_id?: string | null
          marketing_investment_range?: string | null
          monthly_revenue_range?: string | null
          name?: string | null
          nome_agenda?: string | null
          nome_agenda_em?: string | null
          phone_number: string
          profile_picture_url?: string | null
          source?: string | null
          state?: string | null
          tags?: string[] | null
          tenant_id?: string | null
          tracking_link_id?: string | null
          updated_at?: string
          user_id: string
          whatsapp_id?: string | null
          whatsapp_lid?: string | null
        }
        Update: {
          blocked_at?: string | null
          blocked_reason?: string | null
          business_type?: string | null
          call_name?: string | null
          city?: string | null
          client_memory?: Json | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          email?: string | null
          employee_count_range?: string | null
          first_contact_date?: string
          followup_recovered_at?: string | null
          id?: string
          is_blocked?: boolean | null
          is_business?: boolean | null
          last_activity?: string
          lead_capture_code_id?: string | null
          marketing_investment_range?: string | null
          monthly_revenue_range?: string | null
          name?: string | null
          nome_agenda?: string | null
          nome_agenda_em?: string | null
          phone_number?: string
          profile_picture_url?: string | null
          source?: string | null
          state?: string | null
          tags?: string[] | null
          tenant_id?: string | null
          tracking_link_id?: string | null
          updated_at?: string
          user_id?: string
          whatsapp_id?: string | null
          whatsapp_lid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contacts_lead_capture_code_tenant_fkey"
            columns: ["lead_capture_code_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "lead_capture_codes"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "contacts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contacts_tracking_link_tenant_fkey"
            columns: ["tracking_link_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "tracking_links"
            referencedColumns: ["id", "tenant_id"]
          },
        ]
      }
      conversation_states: {
        Row: {
          conversation_id: string
          created_at: string
          current_state: string
          id: string
          last_action: string | null
          last_action_at: string | null
          scheduling_context: Json | null
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          conversation_id: string
          created_at?: string
          current_state?: string
          id?: string
          last_action?: string | null
          last_action_at?: string | null
          scheduling_context?: Json | null
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          conversation_id?: string
          created_at?: string
          current_state?: string
          id?: string
          last_action?: string | null
          last_action_at?: string | null
          scheduling_context?: Json | null
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversation_states_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: true
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_states_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      conversation_transfers: {
        Row: {
          actor_user_id: string
          conversation_id: string
          created_at: string
          deal_id: string | null
          from_member_id: string | null
          id: string
          reason: string | null
          tenant_id: string
          to_member_id: string | null
        }
        Insert: {
          actor_user_id: string
          conversation_id: string
          created_at?: string
          deal_id?: string | null
          from_member_id?: string | null
          id?: string
          reason?: string | null
          tenant_id: string
          to_member_id?: string | null
        }
        Update: {
          actor_user_id?: string
          conversation_id?: string
          created_at?: string
          deal_id?: string | null
          from_member_id?: string | null
          id?: string
          reason?: string | null
          tenant_id?: string
          to_member_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "conversation_transfers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      conversations: {
        Row: {
          ai_intro_sent_at: string | null
          assigned_team: Database["public"]["Enums"]["team_assignment"] | null
          assigned_user_id: string | null
          contact_id: string
          created_at: string
          followup_count: number
          followup_last_sent_at: string | null
          followup_liberado: boolean | null
          followup_next_at: string | null
          handoff_at: string | null
          handoff_origin: string | null
          human_first_reply_at: string | null
          ia_retomada_em: string | null
          id: string
          is_active: boolean
          last_message_at: string
          marcada_nao_lida_em: string | null
          metadata: Json | null
          nina_context: Json | null
          off_hours_notified_at: string | null
          started_at: string
          status: Database["public"]["Enums"]["conversation_status"]
          tags: string[] | null
          tenant_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          ai_intro_sent_at?: string | null
          assigned_team?: Database["public"]["Enums"]["team_assignment"] | null
          assigned_user_id?: string | null
          contact_id: string
          created_at?: string
          followup_count?: number
          followup_last_sent_at?: string | null
          followup_liberado?: boolean | null
          followup_next_at?: string | null
          handoff_at?: string | null
          handoff_origin?: string | null
          human_first_reply_at?: string | null
          ia_retomada_em?: string | null
          id?: string
          is_active?: boolean
          last_message_at?: string
          marcada_nao_lida_em?: string | null
          metadata?: Json | null
          nina_context?: Json | null
          off_hours_notified_at?: string | null
          started_at?: string
          status?: Database["public"]["Enums"]["conversation_status"]
          tags?: string[] | null
          tenant_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          ai_intro_sent_at?: string | null
          assigned_team?: Database["public"]["Enums"]["team_assignment"] | null
          assigned_user_id?: string | null
          contact_id?: string
          created_at?: string
          followup_count?: number
          followup_last_sent_at?: string | null
          followup_liberado?: boolean | null
          followup_next_at?: string | null
          handoff_at?: string | null
          handoff_origin?: string | null
          human_first_reply_at?: string | null
          ia_retomada_em?: string | null
          id?: string
          is_active?: boolean
          last_message_at?: string
          marcada_nao_lida_em?: string | null
          metadata?: Json | null
          nina_context?: Json | null
          off_hours_notified_at?: string | null
          started_at?: string
          status?: Database["public"]["Enums"]["conversation_status"]
          tags?: string[] | null
          tenant_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversations_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts_with_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_activities: {
        Row: {
          completed_at: string | null
          created_at: string | null
          created_by: string | null
          deal_id: string
          description: string | null
          id: string
          is_completed: boolean | null
          scheduled_at: string | null
          tenant_id: string | null
          title: string
          type: string
          updated_at: string | null
          user_id: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string | null
          created_by?: string | null
          deal_id: string
          description?: string | null
          id?: string
          is_completed?: boolean | null
          scheduled_at?: string | null
          tenant_id?: string | null
          title: string
          type?: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string | null
          created_by?: string | null
          deal_id?: string
          description?: string | null
          id?: string
          is_completed?: boolean | null
          scheduled_at?: string | null
          tenant_id?: string | null
          title?: string
          type?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_activities_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "team_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_activities_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_activities_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_events: {
        Row: {
          actor_user_id: string | null
          created_at: string
          deal_id: string
          field: string
          id: string
          new_value: Json | null
          old_value: Json | null
          tenant_id: string
        }
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          deal_id: string
          field: string
          id?: string
          new_value?: Json | null
          old_value?: Json | null
          tenant_id: string
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          deal_id?: string
          field?: string
          id?: string
          new_value?: Json | null
          old_value?: Json | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_events_deal_tenant_fkey"
            columns: ["deal_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id", "tenant_id"]
          },
        ]
      }
      deal_items: {
        Row: {
          criado_em: string
          criado_por: string | null
          deal_id: string
          id: string
          preco_unitario: number | null
          product_id: string
          quantidade: number
          tenant_id: string
        }
        Insert: {
          criado_em?: string
          criado_por?: string | null
          deal_id: string
          id?: string
          preco_unitario?: number | null
          product_id: string
          quantidade: number
          tenant_id: string
        }
        Update: {
          criado_em?: string
          criado_por?: string | null
          deal_id?: string
          id?: string
          preco_unitario?: number | null
          product_id?: string
          quantidade?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_items_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_lost_reasons: {
        Row: {
          conta_como_perda: boolean
          created_at: string
          id: string
          is_active: boolean
          label: string
          position: number
          system_key: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          conta_como_perda?: boolean
          created_at?: string
          id?: string
          is_active?: boolean
          label: string
          position?: number
          system_key?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          conta_como_perda?: boolean
          created_at?: string
          id?: string
          is_active?: boolean
          label?: string
          position?: number
          system_key?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_lost_reasons_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_stage_history: {
        Row: {
          deal_id: string
          entered_at: string
          from_stage_id: string | null
          id: string
          source: string
          tenant_id: string
          to_stage_id: string
        }
        Insert: {
          deal_id: string
          entered_at?: string
          from_stage_id?: string | null
          id?: string
          source: string
          tenant_id: string
          to_stage_id: string
        }
        Update: {
          deal_id?: string
          entered_at?: string
          from_stage_id?: string | null
          id?: string
          source?: string
          tenant_id?: string
          to_stage_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_stage_history_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deals: {
        Row: {
          ad_campaign_id: string | null
          ad_campaign_name: string | null
          ad_form_id: string | null
          ad_id: string | null
          ad_platform: string | null
          ad_set_id: string | null
          assigned_at: string | null
          company: string | null
          contact_id: string | null
          created_at: string | null
          ctwa_clid: string | null
          due_date: string | null
          external_lead_id: string | null
          id: string
          lost_at: string | null
          lost_reason: string | null
          lost_reason_id: string | null
          notes: string | null
          owner_id: string | null
          priority: string | null
          stage: string | null
          stage_entered_at: string
          stage_entered_at_estimated: boolean
          stage_id: string
          tags: string[] | null
          tenant_id: string | null
          title: string
          updated_at: string | null
          user_id: string
          value: number | null
          won_at: string | null
        }
        Insert: {
          ad_campaign_id?: string | null
          ad_campaign_name?: string | null
          ad_form_id?: string | null
          ad_id?: string | null
          ad_platform?: string | null
          ad_set_id?: string | null
          assigned_at?: string | null
          company?: string | null
          contact_id?: string | null
          created_at?: string | null
          ctwa_clid?: string | null
          due_date?: string | null
          external_lead_id?: string | null
          id?: string
          lost_at?: string | null
          lost_reason?: string | null
          lost_reason_id?: string | null
          notes?: string | null
          owner_id?: string | null
          priority?: string | null
          stage?: string | null
          stage_entered_at?: string
          stage_entered_at_estimated?: boolean
          stage_id: string
          tags?: string[] | null
          tenant_id?: string | null
          title: string
          updated_at?: string | null
          user_id: string
          value?: number | null
          won_at?: string | null
        }
        Update: {
          ad_campaign_id?: string | null
          ad_campaign_name?: string | null
          ad_form_id?: string | null
          ad_id?: string | null
          ad_platform?: string | null
          ad_set_id?: string | null
          assigned_at?: string | null
          company?: string | null
          contact_id?: string | null
          created_at?: string | null
          ctwa_clid?: string | null
          due_date?: string | null
          external_lead_id?: string | null
          id?: string
          lost_at?: string | null
          lost_reason?: string | null
          lost_reason_id?: string | null
          notes?: string | null
          owner_id?: string | null
          priority?: string | null
          stage?: string | null
          stage_entered_at?: string
          stage_entered_at_estimated?: boolean
          stage_id?: string
          tags?: string[] | null
          tenant_id?: string | null
          title?: string
          updated_at?: string | null
          user_id?: string
          value?: number | null
          won_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "deals_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts_with_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_lost_reason_id_tenant_fkey"
            columns: ["lost_reason_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "deal_lost_reasons"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "deals_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "team_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_stage_id_fkey"
            columns: ["stage_id"]
            isOneToOne: false
            referencedRelation: "pipeline_stages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      e58_juntada_mapa: {
        Row: {
          antes: Json | null
          de: string
          juntado_em: string
          linha: string
          para: string
          tabela: string
          tenant_id: string
        }
        Insert: {
          antes?: Json | null
          de: string
          juntado_em?: string
          linha: string
          para: string
          tabela: string
          tenant_id: string
        }
        Update: {
          antes?: Json | null
          de?: string
          juntado_em?: string
          linha?: string
          para?: string
          tabela?: string
          tenant_id?: string
        }
        Relationships: []
      }
      knowledge_chunks: {
        Row: {
          busca: unknown
          conteudo: string
          id: string
          material_id: string
          ordem: number
          tenant_id: string
        }
        Insert: {
          busca?: unknown
          conteudo: string
          id?: string
          material_id: string
          ordem: number
          tenant_id: string
        }
        Update: {
          busca?: unknown
          conteudo?: string
          id?: string
          material_id?: string
          ordem?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_chunks_material_id_tenant_id_fkey"
            columns: ["material_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "knowledge_materials"
            referencedColumns: ["id", "tenant_id"]
          },
        ]
      }
      knowledge_materials: {
        Row: {
          caracteres: number
          created_at: string
          created_by: string
          id: string
          paginas: number | null
          pedacos: number
          tenant_id: string
          tipo: string
          titulo: string
        }
        Insert: {
          caracteres: number
          created_at?: string
          created_by: string
          id?: string
          paginas?: number | null
          pedacos: number
          tenant_id: string
          tipo: string
          titulo: string
        }
        Update: {
          caracteres?: number
          created_at?: string
          created_by?: string
          id?: string
          paginas?: number | null
          pedacos?: number
          tenant_id?: string
          tipo?: string
          titulo?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_materials_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_capture_codes: {
        Row: {
          code: string
          created_at: string
          id: string
          is_active: boolean
          lp_name: string | null
          tenant_id: string
        }
        Insert: {
          code: string
          created_at?: string
          id?: string
          is_active?: boolean
          lp_name?: string | null
          tenant_id: string
        }
        Update: {
          code?: string
          created_at?: string
          id?: string
          is_active?: boolean
          lp_name?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_capture_codes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_capture_tentativas: {
        Row: {
          created_at: string
          id: number
          ip_hash: string | null
          telefone_hash: string | null
        }
        Insert: {
          created_at?: string
          id?: never
          ip_hash?: string | null
          telefone_hash?: string | null
        }
        Update: {
          created_at?: string
          id?: never
          ip_hash?: string | null
          telefone_hash?: string | null
        }
        Relationships: []
      }
      marketing_metricas: {
        Row: {
          alterado_em: string
          alterado_por: string | null
          metricas: string[]
          tenant_id: string
        }
        Insert: {
          alterado_em?: string
          alterado_por?: string | null
          metricas: string[]
          tenant_id: string
        }
        Update: {
          alterado_em?: string
          alterado_por?: string | null
          metricas?: string[]
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketing_metricas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      message_grouping_queue: {
        Row: {
          contacts_data: Json | null
          created_at: string
          id: string
          message_data: Json
          message_id: string | null
          phone_number_id: string
          process_after: string | null
          processed: boolean
          tenant_id: string | null
          whatsapp_message_id: string
        }
        Insert: {
          contacts_data?: Json | null
          created_at?: string
          id?: string
          message_data: Json
          message_id?: string | null
          phone_number_id: string
          process_after?: string | null
          processed?: boolean
          tenant_id?: string | null
          whatsapp_message_id: string
        }
        Update: {
          contacts_data?: Json | null
          created_at?: string
          id?: string
          message_data?: Json
          message_id?: string | null
          phone_number_id?: string
          process_after?: string | null
          processed?: boolean
          tenant_id?: string | null
          whatsapp_message_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "message_grouping_queue_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_grouping_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      message_processing_queue: {
        Row: {
          created_at: string
          error_message: string | null
          id: string
          phone_number_id: string
          priority: number
          processed_at: string | null
          raw_data: Json
          retry_count: number
          scheduled_for: string | null
          status: Database["public"]["Enums"]["queue_status"]
          tenant_id: string | null
          updated_at: string
          whatsapp_message_id: string
        }
        Insert: {
          created_at?: string
          error_message?: string | null
          id?: string
          phone_number_id: string
          priority?: number
          processed_at?: string | null
          raw_data: Json
          retry_count?: number
          scheduled_for?: string | null
          status?: Database["public"]["Enums"]["queue_status"]
          tenant_id?: string | null
          updated_at?: string
          whatsapp_message_id: string
        }
        Update: {
          created_at?: string
          error_message?: string | null
          id?: string
          phone_number_id?: string
          priority?: number
          processed_at?: string | null
          raw_data?: Json
          retry_count?: number
          scheduled_for?: string | null
          status?: Database["public"]["Enums"]["queue_status"]
          tenant_id?: string | null
          updated_at?: string
          whatsapp_message_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "message_processing_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          content: string | null
          conversation_id: string
          created_at: string
          delivered_at: string | null
          from_type: Database["public"]["Enums"]["message_from"]
          id: string
          media_type: string | null
          media_url: string | null
          metadata: Json | null
          nina_response_time: number | null
          processed_by_nina: boolean | null
          read_at: string | null
          reply_to_id: string | null
          sent_at: string
          status: Database["public"]["Enums"]["message_status"]
          tenant_id: string
          type: Database["public"]["Enums"]["message_type"]
          user_id: string
          whatsapp_message_id: string | null
        }
        Insert: {
          content?: string | null
          conversation_id: string
          created_at?: string
          delivered_at?: string | null
          from_type: Database["public"]["Enums"]["message_from"]
          id?: string
          media_type?: string | null
          media_url?: string | null
          metadata?: Json | null
          nina_response_time?: number | null
          processed_by_nina?: boolean | null
          read_at?: string | null
          reply_to_id?: string | null
          sent_at?: string
          status?: Database["public"]["Enums"]["message_status"]
          tenant_id: string
          type?: Database["public"]["Enums"]["message_type"]
          user_id: string
          whatsapp_message_id?: string | null
        }
        Update: {
          content?: string | null
          conversation_id?: string
          created_at?: string
          delivered_at?: string | null
          from_type?: Database["public"]["Enums"]["message_from"]
          id?: string
          media_type?: string | null
          media_url?: string | null
          metadata?: Json | null
          nina_response_time?: number | null
          processed_by_nina?: boolean | null
          read_at?: string | null
          reply_to_id?: string | null
          sent_at?: string
          status?: Database["public"]["Enums"]["message_status"]
          tenant_id?: string
          type?: Database["public"]["Enums"]["message_type"]
          user_id?: string
          whatsapp_message_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_reply_to_id_fkey"
            columns: ["reply_to_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_ads: {
        Row: {
          ad_account_id: string
          ad_id: string
          campaign_id: string | null
          creative_id: string | null
          effective_status: string | null
          format: string | null
          id: string
          name: string | null
          status: string | null
          synced_at: string
          tenant_id: string
          thumbnail_url: string | null
          video_id: string | null
        }
        Insert: {
          ad_account_id: string
          ad_id: string
          campaign_id?: string | null
          creative_id?: string | null
          effective_status?: string | null
          format?: string | null
          id?: string
          name?: string | null
          status?: string | null
          synced_at?: string
          tenant_id: string
          thumbnail_url?: string | null
          video_id?: string | null
        }
        Update: {
          ad_account_id?: string
          ad_id?: string
          campaign_id?: string | null
          creative_id?: string | null
          effective_status?: string | null
          format?: string | null
          id?: string
          name?: string | null
          status?: string | null
          synced_at?: string
          tenant_id?: string
          thumbnail_url?: string | null
          video_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "meta_ads_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_campaign_window_insights: {
        Row: {
          ad_account_id: string
          campaign_id: string
          clicks: number | null
          conversas_iniciadas: number | null
          date_preset: string
          date_start: string | null
          date_stop: string | null
          id: string
          impressions: number | null
          leads: number | null
          leads_action_type: string | null
          reach: number | null
          frequency: number | null
          spend: number | null
          synced_at: string
          tenant_id: string
        }
        Insert: {
          ad_account_id: string
          campaign_id: string
          clicks?: number | null
          conversas_iniciadas?: number | null
          date_preset: string
          date_start?: string | null
          date_stop?: string | null
          id?: string
          impressions?: number | null
          leads?: number | null
          leads_action_type?: string | null
          reach?: number | null
          frequency?: number | null
          spend?: number | null
          synced_at?: string
          tenant_id: string
        }
        Update: {
          ad_account_id?: string
          campaign_id?: string
          clicks?: number | null
          conversas_iniciadas?: number | null
          date_preset?: string
          date_start?: string | null
          date_stop?: string | null
          id?: string
          impressions?: number | null
          leads?: number | null
          leads_action_type?: string | null
          reach?: number | null
          frequency?: number | null
          spend?: number | null
          synced_at?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "meta_campaign_window_insights_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_campaigns: {
        Row: {
          ad_account_id: string
          campaign_id: string
          clicks: number | null
          created_time: string | null
          daily_budget: number | null
          effective_status: string | null
          id: string
          impressions: number | null
          insights_date_start: string | null
          insights_date_stop: string | null
          leads: number | null
          leads_action_type: string | null
          name: string | null
          objective: string | null
          spend: number | null
          status: string | null
          synced_at: string
          tenant_id: string
        }
        Insert: {
          ad_account_id: string
          campaign_id: string
          clicks?: number | null
          created_time?: string | null
          daily_budget?: number | null
          effective_status?: string | null
          id?: string
          impressions?: number | null
          insights_date_start?: string | null
          insights_date_stop?: string | null
          leads?: number | null
          leads_action_type?: string | null
          name?: string | null
          objective?: string | null
          spend?: number | null
          status?: string | null
          synced_at?: string
          tenant_id: string
        }
        Update: {
          ad_account_id?: string
          campaign_id?: string
          clicks?: number | null
          created_time?: string | null
          daily_budget?: number | null
          effective_status?: string | null
          id?: string
          impressions?: number | null
          insights_date_start?: string | null
          insights_date_stop?: string | null
          leads?: number | null
          leads_action_type?: string | null
          name?: string | null
          objective?: string | null
          spend?: number | null
          status?: string | null
          synced_at?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "meta_campaigns_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_lead_pages: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          page_id: string
          page_name: string | null
          subscribed_at: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          page_id: string
          page_name?: string | null
          subscribed_at?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          page_id?: string
          page_name?: string | null
          subscribed_at?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "meta_lead_pages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_leadgen_webhook_log: {
        Row: {
          detail: string | null
          form_id: string | null
          id: string
          leadgen_id: string | null
          outcome: string | null
          page_id: string | null
          payload: Json | null
          received_at: string
        }
        Insert: {
          detail?: string | null
          form_id?: string | null
          id?: string
          leadgen_id?: string | null
          outcome?: string | null
          page_id?: string | null
          payload?: Json | null
          received_at?: string
        }
        Update: {
          detail?: string | null
          form_id?: string | null
          id?: string
          leadgen_id?: string | null
          outcome?: string | null
          page_id?: string | null
          payload?: Json | null
          received_at?: string
        }
        Relationships: []
      }
      meta_sync_runs: {
        Row: {
          ad_account_id: string
          ads: number | null
          campaigns: number | null
          error_message: string | null
          finished_at: string | null
          id: string
          started_at: string
          status: string
          tenant_id: string
          triggered_by: string
          warnings: Json
        }
        Insert: {
          ad_account_id: string
          ads?: number | null
          campaigns?: number | null
          error_message?: string | null
          finished_at?: string | null
          id?: string
          started_at?: string
          status?: string
          tenant_id: string
          triggered_by: string
          warnings?: Json
        }
        Update: {
          ad_account_id?: string
          ads?: number | null
          campaigns?: number | null
          error_message?: string | null
          finished_at?: string | null
          id?: string
          started_at?: string
          status?: string
          tenant_id?: string
          triggered_by?: string
          warnings?: Json
        }
        Relationships: [
          {
            foreignKeyName: "meta_sync_runs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      nina_business_hours: {
        Row: {
          closes_at: string | null
          created_at: string
          id: string
          is_closed: boolean
          opens_at: string | null
          tenant_id: string
          updated_at: string
          weekday: number
        }
        Insert: {
          closes_at?: string | null
          created_at?: string
          id?: string
          is_closed?: boolean
          opens_at?: string | null
          tenant_id: string
          updated_at?: string
          weekday: number
        }
        Update: {
          closes_at?: string | null
          created_at?: string
          id?: string
          is_closed?: boolean
          opens_at?: string | null
          tenant_id?: string
          updated_at?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "nina_business_hours_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      nina_processing_queue: {
        Row: {
          claimed_at: string | null
          contact_id: string
          context_data: Json | null
          conversation_id: string
          created_at: string
          error_message: string | null
          id: string
          message_id: string | null
          priority: number
          processed_at: string | null
          retry_count: number
          scheduled_for: string | null
          status: Database["public"]["Enums"]["queue_status"]
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          claimed_at?: string | null
          contact_id: string
          context_data?: Json | null
          conversation_id: string
          created_at?: string
          error_message?: string | null
          id?: string
          message_id?: string | null
          priority?: number
          processed_at?: string | null
          retry_count?: number
          scheduled_for?: string | null
          status?: Database["public"]["Enums"]["queue_status"]
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          claimed_at?: string | null
          contact_id?: string
          context_data?: Json | null
          conversation_id?: string
          created_at?: string
          error_message?: string | null
          id?: string
          message_id?: string | null
          priority?: number
          processed_at?: string | null
          retry_count?: number
          scheduled_for?: string | null
          status?: Database["public"]["Enums"]["queue_status"]
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "nina_processing_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      nina_settings: {
        Row: {
          agent_profile: Json
          agent_tested_at: string | null
          ai_model_mode: string | null
          ai_scheduling_enabled: boolean | null
          ativada_em: string | null
          auto_response_enabled: boolean
          business_days: number[]
          business_hours_end: string
          business_hours_start: string
          company_name: string | null
          created_at: string
          elevenlabs_api_key: string | null
          elevenlabs_model: string | null
          elevenlabs_similarity_boost: number
          elevenlabs_speaker_boost: boolean
          elevenlabs_speed: number | null
          elevenlabs_stability: number
          elevenlabs_style: number
          elevenlabs_use_platform_account: boolean
          elevenlabs_voice_id: string
          evolution_api_key: string | null
          evolution_base_url: string | null
          evolution_instance_name: string | null
          evolution_webhook_secret: string | null
          followup_delay_hours: number
          followup_enabled: boolean
          followup_max_attempts: number
          grouping_delay_seconds: number
          handoff_message: string | null
          id: string
          is_active: boolean
          message_breaking_enabled: boolean
          meta_access_token: string | null
          meta_ad_account_id: string | null
          meta_sync_last_attempt_at: string | null
          off_hours_message: string | null
          playbook_raw: string | null
          qualification_questions: Json | null
          response_delay_max: number
          response_delay_min: number
          sdr_name: string | null
          system_prompt_override: string | null
          tem_elevenlabs_api_key: boolean | null
          tem_evolution_api_key: boolean | null
          tem_evolution_webhook_secret: boolean | null
          tem_meta_access_token: boolean | null
          tem_whatsapp_access_token: boolean | null
          tem_whatsapp_app_secret: boolean | null
          tem_whatsapp_phone_number_id: boolean | null
          tem_whatsapp_verify_token: boolean | null
          tem_zapi_client_token: boolean | null
          tem_zapi_token: boolean | null
          tenant_id: string | null
          test_phone_numbers: Json | null
          test_system_prompt: string | null
          timezone: string
          updated_at: string
          user_id: string
          whatsapp_access_token: string | null
          whatsapp_app_secret: string | null
          whatsapp_business_account_id: string | null
          whatsapp_connected_at: string | null
          whatsapp_connection_status: string
          whatsapp_messaging_account_id: string | null
          whatsapp_number: string | null
          whatsapp_numero_final: string | null
          whatsapp_phone_number_id: string | null
          whatsapp_provider: Database["public"]["Enums"]["whatsapp_provider"]
          whatsapp_verify_token: string | null
          zapi_client_token: string | null
          zapi_instance_id: string | null
          zapi_token: string | null
          zapi_webhook_url: string | null
        }
        Insert: {
          agent_profile?: Json
          agent_tested_at?: string | null
          ai_model_mode?: string | null
          ai_scheduling_enabled?: boolean | null
          ativada_em?: string | null
          auto_response_enabled?: boolean
          business_days?: number[]
          business_hours_end?: string
          business_hours_start?: string
          company_name?: string | null
          created_at?: string
          elevenlabs_api_key?: string | null
          elevenlabs_model?: string | null
          elevenlabs_similarity_boost?: number
          elevenlabs_speaker_boost?: boolean
          elevenlabs_speed?: number | null
          elevenlabs_stability?: number
          elevenlabs_style?: number
          elevenlabs_use_platform_account?: boolean
          elevenlabs_voice_id?: string
          evolution_api_key?: string | null
          evolution_base_url?: string | null
          evolution_instance_name?: string | null
          evolution_webhook_secret?: string | null
          followup_delay_hours?: number
          followup_enabled?: boolean
          followup_max_attempts?: number
          grouping_delay_seconds?: number
          handoff_message?: string | null
          id?: string
          is_active?: boolean
          message_breaking_enabled?: boolean
          meta_access_token?: string | null
          meta_ad_account_id?: string | null
          meta_sync_last_attempt_at?: string | null
          off_hours_message?: string | null
          playbook_raw?: string | null
          qualification_questions?: Json | null
          response_delay_max?: number
          response_delay_min?: number
          sdr_name?: string | null
          system_prompt_override?: string | null
          tem_elevenlabs_api_key?: boolean | null
          tem_evolution_api_key?: boolean | null
          tem_evolution_webhook_secret?: boolean | null
          tem_meta_access_token?: boolean | null
          tem_whatsapp_access_token?: boolean | null
          tem_whatsapp_app_secret?: boolean | null
          tem_whatsapp_phone_number_id?: boolean | null
          tem_whatsapp_verify_token?: boolean | null
          tem_zapi_client_token?: boolean | null
          tem_zapi_token?: boolean | null
          tenant_id?: string | null
          test_phone_numbers?: Json | null
          test_system_prompt?: string | null
          timezone?: string
          updated_at?: string
          user_id: string
          whatsapp_access_token?: string | null
          whatsapp_app_secret?: string | null
          whatsapp_business_account_id?: string | null
          whatsapp_connected_at?: string | null
          whatsapp_connection_status?: string
          whatsapp_messaging_account_id?: string | null
          whatsapp_number?: string | null
          whatsapp_numero_final?: string | null
          whatsapp_phone_number_id?: string | null
          whatsapp_provider?: Database["public"]["Enums"]["whatsapp_provider"]
          whatsapp_verify_token?: string | null
          zapi_client_token?: string | null
          zapi_instance_id?: string | null
          zapi_token?: string | null
          zapi_webhook_url?: string | null
        }
        Update: {
          agent_profile?: Json
          agent_tested_at?: string | null
          ai_model_mode?: string | null
          ai_scheduling_enabled?: boolean | null
          ativada_em?: string | null
          auto_response_enabled?: boolean
          business_days?: number[]
          business_hours_end?: string
          business_hours_start?: string
          company_name?: string | null
          created_at?: string
          elevenlabs_api_key?: string | null
          elevenlabs_model?: string | null
          elevenlabs_similarity_boost?: number
          elevenlabs_speaker_boost?: boolean
          elevenlabs_speed?: number | null
          elevenlabs_stability?: number
          elevenlabs_style?: number
          elevenlabs_use_platform_account?: boolean
          elevenlabs_voice_id?: string
          evolution_api_key?: string | null
          evolution_base_url?: string | null
          evolution_instance_name?: string | null
          evolution_webhook_secret?: string | null
          followup_delay_hours?: number
          followup_enabled?: boolean
          followup_max_attempts?: number
          grouping_delay_seconds?: number
          handoff_message?: string | null
          id?: string
          is_active?: boolean
          message_breaking_enabled?: boolean
          meta_access_token?: string | null
          meta_ad_account_id?: string | null
          meta_sync_last_attempt_at?: string | null
          off_hours_message?: string | null
          playbook_raw?: string | null
          qualification_questions?: Json | null
          response_delay_max?: number
          response_delay_min?: number
          sdr_name?: string | null
          system_prompt_override?: string | null
          tem_elevenlabs_api_key?: boolean | null
          tem_evolution_api_key?: boolean | null
          tem_evolution_webhook_secret?: boolean | null
          tem_meta_access_token?: boolean | null
          tem_whatsapp_access_token?: boolean | null
          tem_whatsapp_app_secret?: boolean | null
          tem_whatsapp_phone_number_id?: boolean | null
          tem_whatsapp_verify_token?: boolean | null
          tem_zapi_client_token?: boolean | null
          tem_zapi_token?: boolean | null
          tenant_id?: string | null
          test_phone_numbers?: Json | null
          test_system_prompt?: string | null
          timezone?: string
          updated_at?: string
          user_id?: string
          whatsapp_access_token?: string | null
          whatsapp_app_secret?: string | null
          whatsapp_business_account_id?: string | null
          whatsapp_connected_at?: string | null
          whatsapp_connection_status?: string
          whatsapp_messaging_account_id?: string | null
          whatsapp_number?: string | null
          whatsapp_numero_final?: string | null
          whatsapp_phone_number_id?: string | null
          whatsapp_provider?: Database["public"]["Enums"]["whatsapp_provider"]
          whatsapp_verify_token?: string | null
          zapi_client_token?: string | null
          zapi_instance_id?: string | null
          zapi_token?: string | null
          zapi_webhook_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "nina_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      nina_stage_decision_log: {
        Row: {
          confidence: number | null
          contact_id: string
          conversation_id: string
          created_at: string
          deal_id: string | null
          from_stage_id: string | null
          id: string
          interaction_count: number | null
          moved: boolean
          outcome: string
          reasoning: string | null
          suggested_stage_id: string | null
          tenant_id: string
        }
        Insert: {
          confidence?: number | null
          contact_id: string
          conversation_id: string
          created_at?: string
          deal_id?: string | null
          from_stage_id?: string | null
          id?: string
          interaction_count?: number | null
          moved: boolean
          outcome: string
          reasoning?: string | null
          suggested_stage_id?: string | null
          tenant_id: string
        }
        Update: {
          confidence?: number | null
          contact_id?: string
          conversation_id?: string
          created_at?: string
          deal_id?: string | null
          from_stage_id?: string | null
          id?: string
          interaction_count?: number | null
          moved?: boolean
          outcome?: string
          reasoning?: string | null
          suggested_stage_id?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      notes: {
        Row: {
          author_id: string
          body: string
          contact_id: string
          conversation_id: string | null
          created_at: string
          deal_id: string | null
          id: string
          tenant_id: string
        }
        Insert: {
          author_id: string
          body: string
          contact_id: string
          conversation_id?: string | null
          created_at?: string
          deal_id?: string | null
          id?: string
          tenant_id: string
        }
        Update: {
          author_id?: string
          body?: string
          contact_id?: string
          conversation_id?: string | null
          created_at?: string
          deal_id?: string | null
          id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notes_contact_tenant_fkey"
            columns: ["contact_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "notes_conversation_tenant_fkey"
            columns: ["conversation_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "notes_deal_tenant_fkey"
            columns: ["deal_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          body: string | null
          contact_id: string | null
          conversation_id: string | null
          created_at: string
          deal_id: string | null
          id: string
          kind: string
          meta: Json | null
          read_at: string | null
          recipient_user_id: string
          tenant_id: string
          title: string
        }
        Insert: {
          body?: string | null
          contact_id?: string | null
          conversation_id?: string | null
          created_at?: string
          deal_id?: string | null
          id?: string
          kind: string
          meta?: Json | null
          read_at?: string | null
          recipient_user_id: string
          tenant_id: string
          title: string
        }
        Update: {
          body?: string | null
          contact_id?: string | null
          conversation_id?: string | null
          created_at?: string
          deal_id?: string | null
          id?: string
          kind?: string
          meta?: Json | null
          read_at?: string | null
          recipient_user_id?: string
          tenant_id?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      order_items: {
        Row: {
          created_at: string
          id: string
          image_url: string | null
          name: string
          order_id: string
          position: number
          product_id: string | null
          quantity: number
          tenant_id: string
          unit_price: number
          variation: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          image_url?: string | null
          name: string
          order_id: string
          position?: number
          product_id?: string | null
          quantity: number
          tenant_id: string
          unit_price: number
          variation?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          image_url?: string | null
          name?: string
          order_id?: string
          position?: number
          product_id?: string | null
          quantity?: number
          tenant_id?: string
          unit_price?: number
          variation?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_items_order_mesma_empresa_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_items_product_mesma_empresa_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          code: string | null
          contact_id: string | null
          created_at: string
          customer_name: string | null
          customer_phone: string | null
          cycle_id: string | null
          deal_id: string | null
          decided_at: string | null
          decided_by: string | null
          external_id: string | null
          external_status: string | null
          id: string
          raw: Json | null
          reseller_id: string | null
          source: string
          status: string
          storefront_id: string | null
          tenant_id: string
          total: number
          updated_at: string
        }
        Insert: {
          code?: string | null
          contact_id?: string | null
          created_at?: string
          customer_name?: string | null
          customer_phone?: string | null
          cycle_id?: string | null
          deal_id?: string | null
          decided_at?: string | null
          decided_by?: string | null
          external_id?: string | null
          external_status?: string | null
          id?: string
          raw?: Json | null
          reseller_id?: string | null
          source: string
          status?: string
          storefront_id?: string | null
          tenant_id: string
          total: number
          updated_at?: string
        }
        Update: {
          code?: string | null
          contact_id?: string | null
          created_at?: string
          customer_name?: string | null
          customer_phone?: string | null
          cycle_id?: string | null
          deal_id?: string | null
          decided_at?: string | null
          decided_by?: string | null
          external_id?: string | null
          external_status?: string | null
          id?: string
          raw?: Json | null
          reseller_id?: string | null
          source?: string
          status?: string
          storefront_id?: string | null
          tenant_id?: string
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_reseller_mesma_empresa_fkey"
            columns: ["tenant_id", "reseller_id"]
            isOneToOne: false
            referencedRelation: "resellers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_storefront_mesma_empresa_fkey"
            columns: ["tenant_id", "storefront_id"]
            isOneToOne: false
            referencedRelation: "storefronts"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pipeline_stages: {
        Row: {
          ai_trigger_criteria: string | null
          color: string
          created_at: string | null
          ia_atende: boolean
          id: string
          is_active: boolean | null
          is_ai_managed: boolean | null
          is_system: boolean | null
          kind: string
          position: number
          tenant_id: string | null
          title: string
          updated_at: string | null
          user_id: string
        }
        Insert: {
          ai_trigger_criteria?: string | null
          color?: string
          created_at?: string | null
          ia_atende?: boolean
          id?: string
          is_active?: boolean | null
          is_ai_managed?: boolean | null
          is_system?: boolean | null
          kind?: string
          position?: number
          tenant_id?: string | null
          title: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          ai_trigger_criteria?: string | null
          color?: string
          created_at?: string | null
          ia_atende?: boolean
          id?: string
          is_active?: boolean | null
          is_ai_managed?: boolean | null
          is_system?: boolean | null
          kind?: string
          position?: number
          tenant_id?: string | null
          title?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pipeline_stages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_admin_access_log: {
        Row: {
          action: string
          admin_user_id: string
          created_at: string
          id: string
          target: string | null
          tenant_id: string | null
        }
        Insert: {
          action: string
          admin_user_id: string
          created_at?: string
          id?: string
          target?: string | null
          tenant_id?: string | null
        }
        Update: {
          action?: string
          admin_user_id?: string
          created_at?: string
          id?: string
          target?: string | null
          tenant_id?: string | null
        }
        Relationships: []
      }
      platform_admin_requests: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by: string | null
          id: string
          reason: string | null
          status: string
          user_email: string
          user_id: string
        }
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          reason?: string | null
          status?: string
          user_email: string
          user_id: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          reason?: string | null
          status?: string
          user_email?: string
          user_id?: string
        }
        Relationships: []
      }
      platform_admins: {
        Row: {
          created_at: string
          granted_by: string | null
          is_qa: boolean
          user_id: string
        }
        Insert: {
          created_at?: string
          granted_by?: string | null
          is_qa?: boolean
          user_id: string
        }
        Update: {
          created_at?: string
          granted_by?: string | null
          is_qa?: boolean
          user_id?: string
        }
        Relationships: []
      }
      products: {
        Row: {
          active: boolean
          category: string | null
          collection: string | null
          color: string | null
          description: string | null
          external_id: string
          first_seen_at: string
          group_key: string | null
          id: string
          image_url: string | null
          last_seen_at: string
          length_cm: number | null
          name: string
          piece_type: string | null
          plating: string | null
          price: number | null
          price_promotional: number | null
          product_url: string | null
          raw: Json | null
          ring_size: string | null
          search_text: string | null
          sku: string | null
          stock: number | null
          tenant_id: string
          updated_at: string
          weight_g: number | null
        }
        Insert: {
          active?: boolean
          category?: string | null
          collection?: string | null
          color?: string | null
          description?: string | null
          external_id: string
          first_seen_at?: string
          group_key?: string | null
          id?: string
          image_url?: string | null
          last_seen_at?: string
          length_cm?: number | null
          name: string
          piece_type?: string | null
          plating?: string | null
          price?: number | null
          price_promotional?: number | null
          product_url?: string | null
          raw?: Json | null
          ring_size?: string | null
          search_text?: string | null
          sku?: string | null
          stock?: number | null
          tenant_id: string
          updated_at?: string
          weight_g?: number | null
        }
        Update: {
          active?: boolean
          category?: string | null
          collection?: string | null
          color?: string | null
          description?: string | null
          external_id?: string
          first_seen_at?: string
          group_key?: string | null
          id?: string
          image_url?: string | null
          last_seen_at?: string
          length_cm?: number | null
          name?: string
          piece_type?: string | null
          plating?: string | null
          price?: number | null
          price_promotional?: number | null
          product_url?: string | null
          raw?: Json | null
          ring_size?: string | null
          search_text?: string | null
          sku?: string | null
          stock?: number | null
          tenant_id?: string
          updated_at?: string
          weight_g?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "products_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      relatorios_compartilhados: {
        Row: {
          blocos: string[]
          created_at: string
          criado_por: string
          desativado_em: string | null
          expires_at: string
          id: string
          period_from: string | null
          period_to: string | null
          retrato: Json
          tenant_id: string
          tenant_nome: string
          token_hash: string
          versao: number
        }
        Insert: {
          blocos: string[]
          created_at?: string
          criado_por: string
          desativado_em?: string | null
          expires_at: string
          id?: string
          period_from?: string | null
          period_to?: string | null
          retrato: Json
          tenant_id: string
          tenant_nome: string
          token_hash: string
          versao?: number
        }
        Update: {
          blocos?: string[]
          created_at?: string
          criado_por?: string
          desativado_em?: string | null
          expires_at?: string
          id?: string
          period_from?: string | null
          period_to?: string | null
          retrato?: Json
          tenant_id?: string
          tenant_nome?: string
          token_hash?: string
          versao?: number
        }
        Relationships: [
          {
            foreignKeyName: "relatorios_compartilhados_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      reseller_candidates: {
        Row: {
          answers: Json | null
          assigned_to: string | null
          contact_id: string
          created_at: string
          decided_at: string | null
          decided_by: string | null
          id: string
          refusal_reason: string | null
          score: number | null
          stage: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          answers?: Json | null
          assigned_to?: string | null
          contact_id: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          refusal_reason?: string | null
          score?: number | null
          stage?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          answers?: Json | null
          assigned_to?: string | null
          contact_id?: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          id?: string
          refusal_reason?: string | null
          score?: number | null
          stage?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reseller_candidates_contact_fkey"
            columns: ["contact_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "reseller_candidates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      reseller_settings: {
        Row: {
          commission_tiers: Json
          created_at: string
          cycle_anchor: string
          cycle_days: number
          id: string
          leader_percent: number
          screening_questions: Json
          settlement_mode: string
          tenant_id: string
        }
        Insert: {
          commission_tiers?: Json
          created_at?: string
          cycle_anchor?: string
          cycle_days?: number
          id?: string
          leader_percent?: number
          screening_questions?: Json
          settlement_mode?: string
          tenant_id: string
        }
        Update: {
          commission_tiers?: Json
          created_at?: string
          cycle_anchor?: string
          cycle_days?: number
          id?: string
          leader_percent?: number
          screening_questions?: Json
          settlement_mode?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reseller_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      resellers: {
        Row: {
          candidate_id: string | null
          conecta_vendedor_id: string | null
          created_at: string
          email: string
          external_catalog_url: string | null
          id: string
          invite_expires_at: string | null
          invite_token: string | null
          is_leader: boolean
          joined_at: string | null
          leader_id: string | null
          name: string
          phone: string
          status: string
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          candidate_id?: string | null
          conecta_vendedor_id?: string | null
          created_at?: string
          email: string
          external_catalog_url?: string | null
          id?: string
          invite_expires_at?: string | null
          invite_token?: string | null
          is_leader?: boolean
          joined_at?: string | null
          leader_id?: string | null
          name: string
          phone: string
          status?: string
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          candidate_id?: string | null
          conecta_vendedor_id?: string | null
          created_at?: string
          email?: string
          external_catalog_url?: string | null
          id?: string
          invite_expires_at?: string | null
          invite_token?: string | null
          is_leader?: boolean
          joined_at?: string | null
          leader_id?: string | null
          name?: string
          phone?: string
          status?: string
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "resellers_candidate_id_fkey"
            columns: ["candidate_id"]
            isOneToOne: false
            referencedRelation: "reseller_candidates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "resellers_leader_mesma_empresa_fkey"
            columns: ["tenant_id", "leader_id"]
            isOneToOne: false
            referencedRelation: "resellers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "resellers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      send_queue: {
        Row: {
          chunk_index: number | null
          contact_id: string
          content: string | null
          conversation_id: string
          created_at: string
          error_message: string | null
          from_type: string
          id: string
          media_url: string | null
          message_id: string | null
          message_type: string
          metadata: Json | null
          priority: number
          queue_item_id: string | null
          retry_count: number
          scheduled_at: string | null
          sent_at: string | null
          status: Database["public"]["Enums"]["queue_status"]
          tenant_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          chunk_index?: number | null
          contact_id: string
          content?: string | null
          conversation_id: string
          created_at?: string
          error_message?: string | null
          from_type?: string
          id?: string
          media_url?: string | null
          message_id?: string | null
          message_type?: string
          metadata?: Json | null
          priority?: number
          queue_item_id?: string | null
          retry_count?: number
          scheduled_at?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["queue_status"]
          tenant_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          chunk_index?: number | null
          contact_id?: string
          content?: string | null
          conversation_id?: string
          created_at?: string
          error_message?: string | null
          from_type?: string
          id?: string
          media_url?: string | null
          message_id?: string | null
          message_type?: string
          metadata?: Json | null
          priority?: number
          queue_item_id?: string | null
          retry_count?: number
          scheduled_at?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["queue_status"]
          tenant_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "send_queue_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "send_queue_queue_item_id_fkey"
            columns: ["queue_item_id"]
            isOneToOne: false
            referencedRelation: "nina_processing_queue"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "send_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      size_guides: {
        Row: {
          active: boolean
          content: string
          created_at: string
          id: string
          image_url: string | null
          piece_type: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          content: string
          created_at?: string
          id?: string
          image_url?: string | null
          piece_type: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          content?: string
          created_at?: string
          id?: string
          image_url?: string | null
          piece_type?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "size_guides_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_items: {
        Row: {
          created_at: string
          id: string
          position: number
          product_id: string
          storefront_id: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          position?: number
          product_id: string
          storefront_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          position?: number
          product_id?: string
          storefront_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "storefront_items_product_mesma_empresa_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "storefront_items_storefront_mesma_empresa_fkey"
            columns: ["tenant_id", "storefront_id"]
            isOneToOne: false
            referencedRelation: "storefronts"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "storefront_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      storefronts: {
        Row: {
          active: boolean
          created_at: string
          id: string
          reseller_id: string | null
          show_all: boolean
          slug: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          reseller_id?: string | null
          show_all?: boolean
          slug: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          reseller_id?: string | null
          show_all?: boolean
          slug?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "storefronts_reseller_mesma_empresa_fkey"
            columns: ["tenant_id", "reseller_id"]
            isOneToOne: false
            referencedRelation: "resellers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "storefronts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tag_definitions: {
        Row: {
          category: string
          color: string
          created_at: string
          id: string
          is_active: boolean
          key: string
          label: string
          tenant_id: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          category?: string
          color?: string
          created_at?: string
          id?: string
          is_active?: boolean
          key: string
          label: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          category?: string
          color?: string
          created_at?: string
          id?: string
          is_active?: boolean
          key?: string
          label?: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tag_definitions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      team_functions: {
        Row: {
          created_at: string
          description: string | null
          id: string
          is_active: boolean | null
          name: string
          tenant_id: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          name: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          name?: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "team_functions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      team_members: {
        Row: {
          avatar: string | null
          created_at: string
          email: string
          function_id: string | null
          id: string
          last_active: string | null
          name: string
          role: Database["public"]["Enums"]["member_role"]
          status: Database["public"]["Enums"]["member_status"]
          team_id: string | null
          tenant_id: string | null
          updated_at: string
          user_id: string | null
          weight: number | null
        }
        Insert: {
          avatar?: string | null
          created_at?: string
          email: string
          function_id?: string | null
          id?: string
          last_active?: string | null
          name: string
          role?: Database["public"]["Enums"]["member_role"]
          status?: Database["public"]["Enums"]["member_status"]
          team_id?: string | null
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
          weight?: number | null
        }
        Update: {
          avatar?: string | null
          created_at?: string
          email?: string
          function_id?: string | null
          id?: string
          last_active?: string | null
          name?: string
          role?: Database["public"]["Enums"]["member_role"]
          status?: Database["public"]["Enums"]["member_status"]
          team_id?: string | null
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
          weight?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "team_members_function_id_fkey"
            columns: ["function_id"]
            isOneToOne: false
            referencedRelation: "team_functions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_members_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_members_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      teams: {
        Row: {
          color: string | null
          created_at: string
          description: string | null
          id: string
          is_active: boolean | null
          name: string
          tenant_id: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          name: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          name?: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "teams_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_ad_accounts: {
        Row: {
          ad_account_id: string
          connected_at: string
          connected_by: string | null
          created_at: string
          disconnected_at: string | null
          disconnected_by: string | null
          id: string
          meta_sync_last_attempt_at: string | null
          tenant_id: string
        }
        Insert: {
          ad_account_id: string
          connected_at?: string
          connected_by?: string | null
          created_at?: string
          disconnected_at?: string | null
          disconnected_by?: string | null
          id?: string
          meta_sync_last_attempt_at?: string | null
          tenant_id: string
        }
        Update: {
          ad_account_id?: string
          connected_at?: string
          connected_by?: string | null
          created_at?: string
          disconnected_at?: string | null
          disconnected_by?: string | null
          id?: string
          meta_sync_last_attempt_at?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_ad_accounts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_goals: {
        Row: {
          created_at: string
          monthly_target: number
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          monthly_target: number
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          monthly_target?: number
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_goals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_invites: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          canceled_at: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string | null
          role: Database["public"]["Enums"]["tenant_role"]
          sent_via: string | null
          tenant_id: string
          token: string
          updated_at: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          canceled_at?: string | null
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          role?: Database["public"]["Enums"]["tenant_role"]
          sent_via?: string | null
          tenant_id: string
          token?: string
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          canceled_at?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          role?: Database["public"]["Enums"]["tenant_role"]
          sent_via?: string | null
          tenant_id?: string
          token?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_invites_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_members: {
        Row: {
          can_setup: boolean
          created_at: string
          id: string
          role: Database["public"]["Enums"]["tenant_role"]
          tenant_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          can_setup?: boolean
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["tenant_role"]
          tenant_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          can_setup?: boolean
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["tenant_role"]
          tenant_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_members_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          edition: string
          has_resellers: boolean
          has_resellers_set_at: string | null
          id: string
          is_qa: boolean
          name: string
          onboarding_completed_at: string | null
          plan: string
          slug: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          edition?: string
          has_resellers?: boolean
          has_resellers_set_at?: string | null
          id?: string
          is_qa?: boolean
          name: string
          onboarding_completed_at?: string | null
          plan?: string
          slug?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          edition?: string
          has_resellers?: boolean
          has_resellers_set_at?: string | null
          id?: string
          is_qa?: boolean
          name?: string
          onboarding_completed_at?: string | null
          plan?: string
          slug?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      tracking_link_clicks: {
        Row: {
          clicked_at: string
          id: string
          ip_hash: string | null
          referer: string | null
          tenant_id: string
          tracking_link_id: string
          ua_hash: string | null
          user_agent: string | null
        }
        Insert: {
          clicked_at?: string
          id?: string
          ip_hash?: string | null
          referer?: string | null
          tenant_id: string
          tracking_link_id: string
          ua_hash?: string | null
          user_agent?: string | null
        }
        Update: {
          clicked_at?: string
          id?: string
          ip_hash?: string | null
          referer?: string | null
          tenant_id?: string
          tracking_link_id?: string
          ua_hash?: string | null
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tracking_link_clicks_link_tenant_fkey"
            columns: ["tracking_link_id", "tenant_id"]
            isOneToOne: false
            referencedRelation: "tracking_links"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "tracking_link_clicks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tracking_links: {
        Row: {
          active: boolean
          archived_at: string | null
          campaign_name: string | null
          channel: string
          code: string
          created_at: string
          created_by: string | null
          destination_phone: string
          id: string
          message_text: string
          name: string
          tenant_id: string
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
        }
        Insert: {
          active?: boolean
          archived_at?: string | null
          campaign_name?: string | null
          channel: string
          code: string
          created_at?: string
          created_by?: string | null
          destination_phone: string
          id?: string
          message_text: string
          name: string
          tenant_id: string
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
        }
        Update: {
          active?: boolean
          archived_at?: string | null
          campaign_name?: string | null
          channel?: string
          code?: string
          created_at?: string
          created_by?: string | null
          destination_phone?: string
          id?: string
          message_text?: string
          name?: string
          tenant_id?: string
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tracking_links_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      webhook_events: {
        Row: {
          avisado_em: string | null
          corpo: Json | null
          error: string | null
          event_id: string
          id: string
          payload: Json
          processed_at: string | null
          provider: string
          proxima_tentativa: string | null
          received_at: string
          tenant_id: string | null
          tentativas: number
        }
        Insert: {
          avisado_em?: string | null
          corpo?: Json | null
          error?: string | null
          event_id: string
          id?: string
          payload?: Json
          processed_at?: string | null
          provider: string
          proxima_tentativa?: string | null
          received_at?: string
          tenant_id?: string | null
          tentativas?: number
        }
        Update: {
          avisado_em?: string | null
          corpo?: Json | null
          error?: string | null
          event_id?: string
          id?: string
          payload?: Json
          processed_at?: string | null
          provider?: string
          proxima_tentativa?: string | null
          received_at?: string
          tenant_id?: string | null
          tentativas?: number
        }
        Relationships: [
          {
            foreignKeyName: "webhook_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_alertas: {
        Row: {
          aberto_em: string
          fechado_em: string | null
          tenant_id: string
          tipo: string
          ultimo_aviso_em: string
        }
        Insert: {
          aberto_em: string
          fechado_em?: string | null
          tenant_id: string
          tipo: string
          ultimo_aviso_em: string
        }
        Update: {
          aberto_em?: string
          fechado_em?: string | null
          tenant_id?: string
          tipo?: string
          ultimo_aviso_em?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_alertas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      zapi_webhook_log: {
        Row: {
          detail: string | null
          id: string
          instance_id: string | null
          outcome: string | null
          payload: Json | null
          received_at: string
        }
        Insert: {
          detail?: string | null
          id?: string
          instance_id?: string | null
          outcome?: string | null
          payload?: Json | null
          received_at?: string
        }
        Update: {
          detail?: string | null
          id?: string
          instance_id?: string | null
          outcome?: string | null
          payload?: Json | null
          received_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      catalog_sources_public: {
        Row: {
          auth_header_name: string | null
          enabled: boolean | null
          field_map: Json | null
          format: string | null
          has_auth: boolean | null
          id: string | null
          items_path: string | null
          last_sync_at: string | null
          last_sync_count: number | null
          last_sync_error: string | null
          last_sync_status: string | null
          next_sync_at: string | null
          source_url: string | null
          sync_every_minutes: number | null
          tenant_id: string | null
          updated_at: string | null
        }
        Insert: {
          auth_header_name?: string | null
          enabled?: boolean | null
          field_map?: Json | null
          format?: string | null
          has_auth?: never
          id?: string | null
          items_path?: string | null
          last_sync_at?: string | null
          last_sync_count?: number | null
          last_sync_error?: string | null
          last_sync_status?: string | null
          next_sync_at?: string | null
          source_url?: string | null
          sync_every_minutes?: number | null
          tenant_id?: string | null
          updated_at?: string | null
        }
        Update: {
          auth_header_name?: string | null
          enabled?: boolean | null
          field_map?: Json | null
          format?: string | null
          has_auth?: never
          id?: string | null
          items_path?: string | null
          last_sync_at?: string | null
          last_sync_count?: number | null
          last_sync_error?: string | null
          last_sync_status?: string | null
          next_sync_at?: string | null
          source_url?: string | null
          sync_every_minutes?: number | null
          tenant_id?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "catalog_sources_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts_with_stats: {
        Row: {
          blocked_at: string | null
          blocked_reason: string | null
          call_name: string | null
          client_memory: Json | null
          created_at: string | null
          email: string | null
          first_contact_date: string | null
          human_messages: number | null
          id: string | null
          is_blocked: boolean | null
          is_business: boolean | null
          last_activity: string | null
          name: string | null
          nina_messages: number | null
          phone_number: string | null
          profile_picture_url: string | null
          tags: string[] | null
          total_messages: number | null
          updated_at: string | null
          user_id: string | null
          user_messages: number | null
          whatsapp_id: string | null
        }
        Relationships: []
      }
      nina_settings_public: {
        Row: {
          agent_profile: Json | null
          agent_tested_at: string | null
          ai_model_mode: string | null
          ai_scheduling_enabled: boolean | null
          ativada_em: string | null
          auto_response_enabled: boolean | null
          business_days: number[] | null
          business_hours_end: string | null
          business_hours_start: string | null
          company_name: string | null
          created_at: string | null
          elevenlabs_model: string | null
          elevenlabs_similarity_boost: number | null
          elevenlabs_speaker_boost: boolean | null
          elevenlabs_speed: number | null
          elevenlabs_stability: number | null
          elevenlabs_style: number | null
          elevenlabs_use_platform_account: boolean | null
          elevenlabs_voice_id: string | null
          evolution_base_url: string | null
          evolution_instance_name: string | null
          followup_delay_hours: number | null
          followup_enabled: boolean | null
          followup_max_attempts: number | null
          grouping_delay_seconds: number | null
          handoff_message: string | null
          id: string | null
          is_active: boolean | null
          message_breaking_enabled: boolean | null
          off_hours_message: string | null
          qualification_questions: Json | null
          response_delay_max: number | null
          response_delay_min: number | null
          sdr_name: string | null
          tem_prompt: boolean | null
          tem_whatsapp_phone_number_id: boolean | null
          tenant_id: string | null
          timezone: string | null
          updated_at: string | null
          user_id: string | null
          whatsapp_api_oficial: boolean | null
          whatsapp_business_account_id: string | null
          whatsapp_conectado: boolean | null
          whatsapp_connected_at: string | null
          whatsapp_connection_status: string | null
          whatsapp_numero_final: string | null
          whatsapp_provider:
            | Database["public"]["Enums"]["whatsapp_provider"]
            | null
          zapi_instance_id: string | null
        }
        Insert: {
          agent_profile?: Json | null
          agent_tested_at?: string | null
          ai_model_mode?: string | null
          ai_scheduling_enabled?: boolean | null
          ativada_em?: string | null
          auto_response_enabled?: boolean | null
          business_days?: number[] | null
          business_hours_end?: string | null
          business_hours_start?: string | null
          company_name?: string | null
          created_at?: string | null
          elevenlabs_model?: string | null
          elevenlabs_similarity_boost?: number | null
          elevenlabs_speaker_boost?: boolean | null
          elevenlabs_speed?: number | null
          elevenlabs_stability?: number | null
          elevenlabs_style?: number | null
          elevenlabs_use_platform_account?: boolean | null
          elevenlabs_voice_id?: string | null
          evolution_base_url?: string | null
          evolution_instance_name?: string | null
          followup_delay_hours?: number | null
          followup_enabled?: boolean | null
          followup_max_attempts?: number | null
          grouping_delay_seconds?: number | null
          handoff_message?: string | null
          id?: string | null
          is_active?: boolean | null
          message_breaking_enabled?: boolean | null
          off_hours_message?: string | null
          qualification_questions?: Json | null
          response_delay_max?: number | null
          response_delay_min?: number | null
          sdr_name?: string | null
          tem_prompt?: never
          tem_whatsapp_phone_number_id?: boolean | null
          tenant_id?: string | null
          timezone?: string | null
          updated_at?: string | null
          user_id?: string | null
          whatsapp_api_oficial?: never
          whatsapp_business_account_id?: string | null
          whatsapp_conectado?: never
          whatsapp_connected_at?: string | null
          whatsapp_connection_status?: string | null
          whatsapp_numero_final?: never
          whatsapp_provider?:
            | Database["public"]["Enums"]["whatsapp_provider"]
            | null
          zapi_instance_id?: string | null
        }
        Update: {
          agent_profile?: Json | null
          agent_tested_at?: string | null
          ai_model_mode?: string | null
          ai_scheduling_enabled?: boolean | null
          ativada_em?: string | null
          auto_response_enabled?: boolean | null
          business_days?: number[] | null
          business_hours_end?: string | null
          business_hours_start?: string | null
          company_name?: string | null
          created_at?: string | null
          elevenlabs_model?: string | null
          elevenlabs_similarity_boost?: number | null
          elevenlabs_speaker_boost?: boolean | null
          elevenlabs_speed?: number | null
          elevenlabs_stability?: number | null
          elevenlabs_style?: number | null
          elevenlabs_use_platform_account?: boolean | null
          elevenlabs_voice_id?: string | null
          evolution_base_url?: string | null
          evolution_instance_name?: string | null
          followup_delay_hours?: number | null
          followup_enabled?: boolean | null
          followup_max_attempts?: number | null
          grouping_delay_seconds?: number | null
          handoff_message?: string | null
          id?: string | null
          is_active?: boolean | null
          message_breaking_enabled?: boolean | null
          off_hours_message?: string | null
          qualification_questions?: Json | null
          response_delay_max?: number | null
          response_delay_min?: number | null
          sdr_name?: string | null
          tem_prompt?: never
          tem_whatsapp_phone_number_id?: boolean | null
          tenant_id?: string | null
          timezone?: string | null
          updated_at?: string | null
          user_id?: string | null
          whatsapp_api_oficial?: never
          whatsapp_business_account_id?: string | null
          whatsapp_conectado?: never
          whatsapp_connected_at?: string | null
          whatsapp_connection_status?: string | null
          whatsapp_numero_final?: never
          whatsapp_provider?:
            | Database["public"]["Enums"]["whatsapp_provider"]
            | null
          zapi_instance_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "nina_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      _relatorio_projetar: {
        Args: { p_chaves: string[]; p_valor: Json }
        Returns: Json
      }
      accept_tenant_invite: { Args: { _token: string }; Returns: string }
      activate_agent: { Args: { p_tenant_id: string }; Returns: string }
      agent_sees_contact: {
        Args: { _contact_id: string; _tenant_id: string }
        Returns: boolean
      }
      agent_sees_conversation: {
        Args: { _conversation_id: string; _tenant_id: string }
        Returns: boolean
      }
      agent_sees_deal: {
        Args: { _owner_id: string; _tenant_id: string }
        Returns: boolean
      }
      agent_sees_deal_id: {
        Args: { _deal_id: string; _tenant_id: string }
        Returns: boolean
      }
      anuncios_dos_negocios: {
        Args: { p_deal_ids: string[]; p_tenant_id: string }
        Returns: {
          ad_platform: string
          deal_id: string
          nome_anuncio: string
          nome_campanha: string
        }[]
      }
      anuncios_opcoes: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: Json
      }
      apply_catalog_import: {
        Args: { p_itens: Json; p_tenant_id: string }
        Returns: Json
      }
      apply_catalog_sync: {
        Args: { p_items: Json; p_tenant_id: string }
        Returns: Json
      }
      approve_candidate: {
        Args: {
          p_candidate_id: string
          p_email?: string
          p_leader_id?: string
          p_name?: string
          p_tenant_id: string
        }
        Returns: string
      }
      archive_tenant: {
        Args: { p_confirm_name: string; p_tenant_id: string }
        Returns: Json
      }
      assign_candidate: {
        Args: { p_candidate_id: string; p_tenant_id: string; p_user_id: string }
        Returns: undefined
      }
      assign_deal_least_loaded: { Args: { _deal_id: string }; Returns: string }
      atendimento_diario_ia: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: Json
      }
      atribuir_vendedor: {
        Args: {
          p_conversation_id: string
          p_deal_id: string
          p_tenant_id: string
        }
        Returns: Json
      }
      avisar_empresas_para_excluir: { Args: never; Returns: number }
      avisar_mensagens_paradas: { Args: never; Returns: number }
      avisar_saude_whatsapp: { Args: { p_agora?: string }; Returns: number }
      cancel_invite: {
        Args: { p_invite_id: string; p_tenant_id: string }
        Returns: undefined
      }
      catalog_overview: {
        Args: { p_tenant_id: string }
        Returns: {
          categories: string[]
          last_sync_at: string
          last_sync_count: number
          last_sync_error: string
          last_sync_status: string
          total_active: number
          total_inactive: number
        }[]
      }
      chat_media_tenant: { Args: { _name: string }; Returns: string }
      claim_due_catalog_sources: {
        Args: { p_limit: number }
        Returns: {
          auth_header_name: string | null
          auth_header_value: string | null
          enabled: boolean
          field_map: Json
          format: string
          id: string
          items_path: string
          last_sync_at: string | null
          last_sync_count: number | null
          last_sync_error: string | null
          last_sync_status: string
          next_sync_at: string | null
          source_url: string
          sync_every_minutes: number
          tenant_id: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "catalog_sources"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_message_processing_batch: {
        Args: { p_limit?: number }
        Returns: {
          created_at: string
          error_message: string | null
          id: string
          phone_number_id: string
          priority: number
          processed_at: string | null
          raw_data: Json
          retry_count: number
          scheduled_for: string | null
          status: Database["public"]["Enums"]["queue_status"]
          tenant_id: string | null
          updated_at: string
          whatsapp_message_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "message_processing_queue"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_meta_ad_account: {
        Args: { _account_id: string; _tenant_id: string }
        Returns: string
      }
      claim_nina_processing_batch: {
        Args: { p_limit?: number; p_tenant_id?: string }
        Returns: {
          claimed_at: string | null
          contact_id: string
          context_data: Json | null
          conversation_id: string
          created_at: string
          error_message: string | null
          id: string
          message_id: string | null
          priority: number
          processed_at: string | null
          retry_count: number
          scheduled_for: string | null
          status: Database["public"]["Enums"]["queue_status"]
          tenant_id: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "nina_processing_queue"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_send_queue_batch: {
        Args: { p_limit?: number; p_tenant_id?: string }
        Returns: {
          chunk_index: number | null
          contact_id: string
          content: string | null
          conversation_id: string
          created_at: string
          error_message: string | null
          from_type: string
          id: string
          media_url: string | null
          message_id: string | null
          message_type: string
          metadata: Json | null
          priority: number
          queue_item_id: string | null
          retry_count: number
          scheduled_at: string | null
          sent_at: string | null
          status: Database["public"]["Enums"]["queue_status"]
          tenant_id: string | null
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "send_queue"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cleanup_processed_message_queue: { Args: never; Returns: undefined }
      cleanup_processed_queues: { Args: never; Returns: undefined }
      close_deal: {
        Args: {
          p_deal_id: string
          p_items?: Json
          p_lost_reason_id?: string
          p_outcome: string
          p_tenant_id: string
          p_value?: number
        }
        Returns: Json
      }
      compartilhar_relatorio: {
        Args: {
          p_blocos: string[]
          p_cards?: number[]
          p_from: string
          p_insight_id?: string
          p_tenant_id: string
          p_to: string
          p_validade_dias?: number
        }
        Returns: Json
      }
      complete_onboarding: { Args: { p_tenant_id: string }; Returns: string }
      connect_meta_ad_account: {
        Args: { p_ad_account_id: string; p_tenant_id: string }
        Returns: string
      }
      consumir_cota_preview: {
        Args: { p_limite: number; p_tenant_id: string }
        Returns: boolean
      }
      contatos_filtrados: {
        Args: {
          p_anuncio?: string
          p_from: string
          p_ids: string[]
          p_tenant_id: string
          p_to: string
        }
        Returns: {
          contact_id: string
          stage_id: string
        }[]
      }
      contatos_lista: {
        Args: {
          p_anuncio?: string
          p_from?: string
          p_ids?: string[]
          p_limit?: number
          p_offset?: number
          p_ordem?: string
          p_sem_etapa?: boolean
          p_stage_id?: string
          p_tenant_id: string
          p_to?: string
        }
        Returns: {
          call_name: string
          created_at: string
          email: string
          id: string
          last_activity: string
          name: string
          phone_number: string
          stage_id: string
          stage_name: string
        }[]
      }
      contatos_resumo: {
        Args: {
          p_anuncio?: string
          p_from?: string
          p_ids?: string[]
          p_tenant_id: string
          p_to?: string
        }
        Returns: {
          etapas: Json
          sem_etapa: number
          total: number
        }[]
      }
      corte_da_primeira_resposta: {
        Args: { p_tenant_id: string }
        Returns: string
      }
      create_reseller: {
        Args: {
          p_email: string
          p_is_leader: boolean
          p_leader_id: string
          p_name: string
          p_phone: string
          p_tenant_id: string
        }
        Returns: string
      }
      create_tenant: { Args: { _name: string }; Returns: string }
      create_tracking_link: {
        Args: {
          p_campaign_name?: string
          p_channel: string
          p_message_text?: string
          p_name: string
          p_tenant_id: string
          p_utm?: Json
        }
        Returns: {
          code: string
          id: string
          short_url: string
        }[]
      }
      current_reseller: {
        Args: never
        Returns: {
          is_leader: boolean
          reseller_id: string
          tenant_id: string
        }[]
      }
      current_tenant_id: { Args: { _user_id?: string }; Returns: string }
      current_user_email: { Args: never; Returns: string }
      dashboard_attention: {
        Args: { p_tenant_id: string }
        Returns: {
          contact_name: string
          conversation_id: string
          waiting_minutes: number
        }[]
      }
      dashboard_resumo: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: {
          conversao: number
          em_andamento: number
          ganhos: number
          leads: number
          meta_mensal: number
          motivos_perda: Json
          perdidos: number
          receita: number
          receita_mes: number
          recuperados: number
          sem_responsavel: number
          tempo_medio_dias: number
        }[]
      }
      decide_platform_access: {
        Args: { p_approve: boolean; p_request_id: string }
        Returns: Json
      }
      definir_metricas_marketing: {
        Args: { p_metricas: string[]; p_tenant_id: string }
        Returns: Json
      }
      delete_contact: {
        Args: { p_contact_id: string; p_tenant_id: string }
        Returns: Json
      }
      desativar_relatorio_compartilhado: {
        Args: { p_id: string; p_tenant_id: string }
        Returns: Json
      }
      destinatarios_do_tenant: {
        Args: {
          p_actor_user_id: string
          p_fallback_user_id?: string
          p_tenant_id: string
        }
        Returns: string[]
      }
      disconnect_meta_ad_account: {
        Args: { p_ad_account_id: string; p_tenant_id: string }
        Returns: string
      }
      escolher_vendedor: {
        Args: { p_tenant_id: string }
        Returns: {
          degrau: number
          team_member_id: string
        }[]
      }
      estado_dos_negocios_dos_contatos: {
        Args: { p_contact_ids: string[]; p_tenant_id: string }
        Returns: {
          contact_id: string
          estado: string
          motivo: string
        }[]
      }
      export_catalog_csv: { Args: { p_tenant_id: string }; Returns: string }
      fechar_deal_nucleo: {
        Args: {
          p_deal_id: string
          p_lost_reason_id: string
          p_outcome: string
          p_stage_id_lido: string
          p_tenant_id: string
          p_value: number
        }
        Returns: string
      }
      fechar_deal_perdido_sistema: {
        Args: {
          p_deal_id: string
          p_stage_id_lido: string
          p_system_key: string
          p_tenant_id: string
        }
        Returns: string
      }
      filtro_de_anuncio: {
        Args: { p_anuncio: string; p_tenant_id: string }
        Returns: Record<string, unknown>
      }
      finish_catalog_sync: {
        Args: {
          p_deactivated: number
          p_error: string
          p_http_status: number
          p_received: number
          p_run_id: string
          p_status: string
          p_tenant_id: string
          p_upserted: number
        }
        Returns: undefined
      }
      funnel_stage_counts: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: Json
      }
      fuso_valido: { Args: { p_fuso: string }; Returns: boolean }
      get_auth_user_id: { Args: never; Returns: string }
      get_invite_by_token: { Args: { p_token: string }; Returns: Json }
      get_lead_context: {
        Args: { p_conversation_id?: string; p_deal_id?: string }
        Returns: Json
      }
      get_lead_timeline: {
        Args: { p_contact_id: string; p_limit?: number }
        Returns: Json
      }
      get_my_notifications: {
        Args: { p_limit?: number; p_only_unread?: boolean }
        Returns: Json
      }
      get_my_pending_counts: { Args: never; Returns: Json }
      get_or_create_conversation_state: {
        Args: { p_conversation_id: string }
        Returns: {
          conversation_id: string
          created_at: string
          current_state: string
          id: string
          last_action: string | null
          last_action_at: string | null
          scheduling_context: Json | null
          tenant_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "conversation_states"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      get_tenant_ai_config: { Args: { p_tenant_id: string }; Returns: Json }
      get_tenant_connection_for_platform: {
        Args: { p_tenant_id: string }
        Returns: Json
      }
      gravar_material_conhecimento: {
        Args: { p_material: Json; p_pedacos: Json; p_tenant_id: string }
        Returns: string
      }
      gravar_mensagens_recuperadas: {
        Args: { p_itens: Json; p_tenant_id: string }
        Returns: Json
      }
      gravar_nomes_da_agenda: {
        Args: { p_itens: Json; p_tenant_id: string }
        Returns: number
      }
      hand_over_tenant: { Args: { p_tenant_id: string }; Returns: Json }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      has_tenant_role: {
        Args: {
          _roles: Database["public"]["Enums"]["tenant_role"][]
          _tenant_id: string
          _user_id?: string
        }
        Returns: boolean
      }
      ia_nao_respondeu: {
        Args: { p_conversation_ids?: string[]; p_tenant_id: string }
        Returns: {
          conversation_id: string
          falhou_em: string
          motivo: string
        }[]
      }
      inicio_da_primeira_resposta: {
        Args: {
          p_conversation_id: string
          p_corte: string
          p_tenant_id: string
        }
        Returns: string
      }
      insight_amostra: {
        Args: {
          p_from: string
          p_limite?: number
          p_tenant_id: string
          p_to: string
        }
        Returns: Json
      }
      insight_metricas: {
        Args: { p_from: string; p_tenant_id: string; p_to: string }
        Returns: Json
      }
      is_platform_admin: { Args: never; Returns: boolean }
      is_platform_admin_qa: { Args: { _user_id?: string }; Returns: boolean }
      is_tenant_member: {
        Args: { _tenant_id: string; _user_id?: string }
        Returns: boolean
      }
      janela_do_tenant: {
        Args: { p_from: string; p_tenant_id: string; p_to: string }
        Returns: {
          fim: string
          ini: string
        }[]
      }
      list_archived_tenants: {
        Args: never
        Returns: {
          deleted_at: string
          deleted_by_name: string
          dono: string
          name: string
          pronta_para_excluir: boolean
          purge_after: string
          tenant_id: string
        }[]
      }
      list_candidates: {
        Args: { p_page?: number; p_stage?: string; p_tenant_id: string }
        Returns: {
          answers: Json
          assigned_to: string
          contact_id: string
          contact_name: string
          contact_phone: string
          created_at: string
          id: string
          origin_link_name: string
          origin_source: string
          refusal_reason: string
          score: number
          stage: string
          total_count: number
        }[]
      }
      list_orders: {
        Args: { p_filters?: Json; p_page?: number; p_tenant_id: string }
        Returns: {
          code: string
          created_at: string
          customer_name: string
          customer_phone: string
          decided_at: string
          external_status: string
          id: string
          items: Json
          reseller_id: string
          reseller_name: string
          source: string
          status: string
          storefront_id: string
          total: number
          total_count: number
        }[]
      }
      list_platform_access_requests: {
        Args: { p_status?: string }
        Returns: Json
      }
      list_resellers: {
        Args: { p_page?: number; p_status?: string; p_tenant_id: string }
        Returns: {
          id: string
          is_leader: boolean
          leader_id: string
          leader_name: string
          name: string
          phone: string
          status: string
          total_count: number
        }[]
      }
      list_size_guides: {
        Args: { p_tenant_id: string }
        Returns: {
          active: boolean
          content: string
          image_url: string
          piece_type: string
          title: string
          updated_at: string
        }[]
      }
      list_tenant_invites: {
        Args: { p_tenant_id: string }
        Returns: {
          created_at: string
          email: string
          expires_at: string
          id: string
          role: string
          sent_via: string
          token: string
        }[]
      }
      list_tenant_members: {
        Args: { p_tenant_id: string }
        Returns: {
          email: string
          full_name: string
          role: string
          user_id: string
        }[]
      }
      list_tenants_for_platform: { Args: never; Returns: Json }
      marcar_conversa_nao_lida: {
        Args: { p_conversation_id: string; p_marcar: boolean }
        Returns: string
      }
      mark_as_candidate: {
        Args: {
          p_answers?: Json
          p_contact_id: string
          p_score?: number
          p_tenant_id: string
        }
        Returns: string
      }
      mark_notifications_read: { Args: { p_ids?: string[] }; Returns: Json }
      member_role_de: {
        Args: { _role: Database["public"]["Enums"]["tenant_role"] }
        Returns: Database["public"]["Enums"]["member_role"]
      }
      membros_equipe_wolf: {
        Args: { p_tenant_id: string }
        Returns: {
          user_id: string
        }[]
      }
      metricas_marketing_validas: { Args: never; Returns: string[] }
      move_candidate: {
        Args: {
          p_candidate_id: string
          p_reason?: string
          p_stage: string
          p_tenant_id: string
        }
        Returns: undefined
      }
      move_deal_stage: {
        Args: { p_deal_id: string; p_stage_id: string; p_tenant_id: string }
        Returns: Json
      }
      my_team_member_ids: { Args: { _tenant_id: string }; Returns: string[] }
      notificacao_visivel: {
        Args: { _kind: string; _tenant_id: string }
        Returns: boolean
      }
      onboarding_pendencias: {
        Args: { p_tenant_id: string }
        Returns: {
          motivo: string
          passo: string
        }[]
      }
      pipeline_filtrados: {
        Args: {
          p_anuncio?: string
          p_busca: string
          p_from: string
          p_owner_id: string
          p_sem_dono: boolean
          p_tenant_id: string
          p_to: string
        }
        Returns: {
          ad_campaign_id: string | null
          ad_campaign_name: string | null
          ad_form_id: string | null
          ad_id: string | null
          ad_platform: string | null
          ad_set_id: string | null
          assigned_at: string | null
          company: string | null
          contact_id: string | null
          created_at: string | null
          ctwa_clid: string | null
          due_date: string | null
          external_lead_id: string | null
          id: string
          lost_at: string | null
          lost_reason: string | null
          lost_reason_id: string | null
          notes: string | null
          owner_id: string | null
          priority: string | null
          stage: string | null
          stage_entered_at: string
          stage_entered_at_estimated: boolean
          stage_id: string
          tags: string[] | null
          tenant_id: string | null
          title: string
          updated_at: string | null
          user_id: string
          value: number | null
          won_at: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "deals"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      pipeline_inicial: {
        Args: {
          p_anuncio?: string
          p_busca?: string
          p_from?: string
          p_limit?: number
          p_owner_id?: string
          p_sem_dono?: boolean
          p_tenant_id: string
          p_to?: string
        }
        Returns: Json
      }
      pipeline_lista: {
        Args: {
          p_anuncio?: string
          p_busca?: string
          p_from?: string
          p_limit?: number
          p_offset?: number
          p_owner_id?: string
          p_sem_dono?: boolean
          p_stage_id?: string
          p_tenant_id: string
          p_to?: string
        }
        Returns: {
          company: string
          contact_call_name: string
          contact_email: string
          contact_id: string
          contact_name: string
          contact_phone_number: string
          contact_source: string
          created_at: string
          due_date: string
          id: string
          lost_at: string
          lost_reason: string
          lost_reason_id: string
          owner_avatar: string
          owner_id: string
          owner_name: string
          priority: string
          qualification_score: Json
          stage: string
          stage_entered_at: string
          stage_id: string
          tags: string[]
          title: string
          value: number
          won_at: string
        }[]
      }
      pipeline_resumo: {
        Args: {
          p_anuncio?: string
          p_busca?: string
          p_from?: string
          p_owner_id?: string
          p_sem_dono?: boolean
          p_tenant_id: string
          p_to?: string
        }
        Returns: {
          conversao: number
          em_aberto: number
          etapas: Json
          ganho_valor: number
          sem_responsavel: number
          total: number
          valor_em_aberto: number
        }[]
      }
      plataforma_age_em: { Args: { p_tenant_id: string }; Returns: boolean }
      platform_tenant_health: { Args: { p_tenant_id: string }; Returns: Json }
      pode_configurar: {
        Args: { _tenant_id: string; _user_id?: string }
        Returns: boolean
      }
      pode_receber_aviso: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: boolean
      }
      purge_tenant: {
        Args: {
          p_backup_md5: string
          p_confirm_name: string
          p_tenant_id: string
        }
        Returns: Json
      }
      reenviar_eventos_pendentes: {
        Args: { p_limite?: number }
        Returns: number
      }
      registrar_clique_link: {
        Args: {
          p_ip_hash: string
          p_link_id: string
          p_referer: string
          p_ua_hash: string
        }
        Returns: string
      }
      registrar_tentativa_lead_capture: {
        Args: { p_ip_hash: string; p_telefone_hash: string }
        Returns: string
      }
      reiniciar_historico_do_contato: {
        Args: { _contact_id: string }
        Returns: Json
      }
      relatorio_anuncios: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: Json
      }
      relatorio_anuncios_dados: {
        Args: { p_from: string; p_tenant_id: string; p_to: string }
        Returns: Json
      }
      relatorio_compartilhado_publico: {
        Args: { p_token: string }
        Returns: Json
      }
      relatorio_periodo: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: Json
      }
      release_stale_catalog_syncs: {
        Args: { p_tenant_id?: string }
        Returns: number
      }
      remove_member: {
        Args: { p_tenant_id: string; p_user_id: string }
        Returns: Json
      }
      report_funnel: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: {
          avg_hours_in_stage: number
          deals_now: number
          entered: number
          position: number
          stage_id: string
          stage_name: string
        }[]
      }
      report_leads_by_channel: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: {
          conversion_rate: number
          leads: number
          source: string
          won: number
        }[]
      }
      report_mais_vendidos: {
        Args: {
          p_from?: string
          p_limit?: number
          p_tenant_id: string
          p_to?: string
        }
        Returns: {
          image_url: string
          nome: string
          product_id: string
          quantidade: number
          receita: number
          vendas: number
        }[]
      }
      report_overview: {
        Args: { p_from?: string; p_tenant_id: string; p_to?: string }
        Returns: {
          avg_first_response_seconds: number
          avg_ticket: number
          avg_time_to_won_hours: number
          conversion_rate: number
          lost: number
          new_leads: number
          open_human_conversations: number
          won: number
        }[]
      }
      request_platform_access: { Args: { p_reason?: string }; Returns: Json }
      reseller_accept_invite: { Args: { p_token: string }; Returns: string }
      reseller_ativa: {
        Args: never
        Returns: {
          brand_name: string
          is_leader: boolean
          name: string
          reseller_id: string
          status: string
          tenant_id: string
        }[]
      }
      reseller_catalog: {
        Args: {
          p_collection?: string
          p_only_mine?: boolean
          p_page?: number
          p_query?: string
        }
        Returns: {
          collection: string
          description: string
          image_url: string
          in_my_storefront: boolean
          min_price: number
          model_key: string
          name: string
          piece_type: string
          total_count: number
          variations: Json
        }[]
      }
      reseller_invite_preview: {
        Args: { p_token: string }
        Returns: {
          brand_name: string
          reseller_name: string
          status: string
        }[]
      }
      reseller_issue_invite: {
        Args: { p_reseller_id: string; p_tenant_id: string }
        Returns: {
          email: string
          token: string
        }[]
      }
      reseller_me: {
        Args: never
        Returns: {
          brand_name: string
          collections: string[]
          current_period: Json
          is_leader: boolean
          name: string
          reseller_id: string
          status: string
          storefront_items_count: number
          storefront_title: string
          storefront_url: string
          uses_conecta: boolean
        }[]
      }
      reseller_normalize_phone: { Args: { p_raw: string }; Returns: string }
      reseller_size_guides: {
        Args: never
        Returns: {
          content: string
          image_url: string
          piece_type: string
          title: string
        }[]
      }
      reseller_storefront_garantir: {
        Args: {
          p_brand: string
          p_name: string
          p_reseller_id: string
          p_tenant_id: string
        }
        Returns: string
      }
      reseller_storefront_set: {
        Args: { p_product_ids: string[]; p_title?: string }
        Returns: {
          items_count: number
          slug: string
          title: string
        }[]
      }
      reseller_storefront_toggle: {
        Args: { p_on: boolean; p_product_id: string }
        Returns: number
      }
      reservar_insight: {
        Args: {
          p_created_by: string
          p_from: string
          p_modelo: string
          p_tenant_id: string
          p_teto_usd: number
          p_to: string
          p_trigger: string
        }
        Returns: Json
      }
      restore_tenant: { Args: { p_tenant_id: string }; Returns: Json }
      saude_whatsapp: {
        Args: { p_horas?: number }
        Returns: {
          acima_10_min: number
          alerta: string
          atraso_maximo_s: number
          atraso_mediano_s: number
          empresa: string
          provedor: string
          recebidas: number
          status_conexao: string
          tenant_id: string
          ultima_recebida: string
        }[]
      }
      saude_whatsapp_dados: {
        Args: { p_agora?: string; p_horas: number }
        Returns: {
          acima_10_min: number
          alerta: string
          atraso_maximo_s: number
          atraso_mediano_s: number
          empresa: string
          provedor: string
          recebidas: number
          status_conexao: string
          tenant_id: string
          ultima_recebida: string
        }[]
      }
      save_agent_atendimento: {
        Args: { p_atendimento: Json; p_tenant_id: string }
        Returns: undefined
      }
      save_agent_profile: {
        Args: {
          p_company_name: string
          p_profile: Json
          p_sdr_name: string
          p_tenant_id: string
        }
        Returns: undefined
      }
      save_agent_prompt: {
        Args: { p_prompt: string; p_tenant_id: string }
        Returns: Json
      }
      save_catalog_source: {
        Args: { p_patch: Json; p_tenant_id: string }
        Returns: undefined
      }
      save_reseller_settings: {
        Args: { p_patch: Json; p_tenant_id: string }
        Returns: {
          commission_tiers: Json
          created_at: string
          cycle_anchor: string
          cycle_days: number
          id: string
          leader_percent: number
          screening_questions: Json
          settlement_mode: string
          tenant_id: string
        }
        SetofOptions: {
          from: "*"
          to: "reseller_settings"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      save_size_guide: {
        Args: {
          p_content: string
          p_image_url: string
          p_piece_type: string
          p_tenant_id: string
          p_title: string
        }
        Returns: {
          active: boolean
          content: string
          created_at: string
          id: string
          image_url: string | null
          piece_type: string
          tenant_id: string
          title: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "size_guides"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      save_tenant_storefront: {
        Args: {
          p_active: boolean
          p_show_all: boolean
          p_slug: string
          p_tenant_id: string
          p_title: string
        }
        Returns: {
          active: boolean
          created_at: string
          id: string
          reseller_id: string | null
          show_all: boolean
          slug: string
          tenant_id: string
          title: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "storefronts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      search_contacts: {
        Args: { p_limit?: number; p_query: string; p_tenant_id: string }
        Returns: {
          call_name: string
          created_at: string
          email: string
          id: string
          last_activity: string
          name: string
          phone_number: string
        }[]
      }
      search_knowledge: {
        Args: { p_limit?: number; p_query: string; p_tenant_id: string }
        Returns: {
          conteudo: string
          material_id: string
          rank: number
          titulo: string
        }[]
      }
      search_products: {
        Args: { p_limit?: number; p_query: string; p_tenant_id: string }
        Returns: {
          category: string
          description: string
          external_id: string
          id: string
          image_url: string
          name: string
          price: number
          price_promotional: number
          product_url: string
          similarity: number
          sku: string
          stock: number
        }[]
      }
      seed_tenant_defaults: {
        Args: { _tenant_id: string; _user_id: string }
        Returns: undefined
      }
      set_ai_paused: {
        Args: { p_paused: boolean; p_tenant_id: string }
        Returns: Json
      }
      set_has_resellers: {
        Args: { p_tenant_id: string; p_value: boolean }
        Returns: undefined
      }
      set_member_role: {
        Args: {
          p_role: Database["public"]["Enums"]["tenant_role"]
          p_tenant_id: string
          p_user_id: string
        }
        Returns: Json
      }
      set_product_attributes: {
        Args: { p_patch: Json; p_product_id: string; p_tenant_id: string }
        Returns: {
          collection: string
          color: string
          group_key: string
          length_cm: number
          piece_type: string
          plating: string
          product_id: string
          ring_size: string
          weight_g: number
        }[]
      }
      set_tenant_edition: {
        Args: {
          p_edition: string
          p_has_resellers: boolean
          p_tenant_id: string
        }
        Returns: undefined
      }
      tenant_activity_feed: {
        Args: { p_desde: string; p_limit?: number; p_tenant_id: string }
        Returns: Json
      }
      tenant_is_joias: { Args: { p_tenant_id: string }; Returns: boolean }
      tenant_uses_conecta: { Args: { p_tenant_id: string }; Returns: boolean }
      texto_de_insight_recusado: {
        Args: { p_siglas?: boolean; p_tenant_id: string; p_texto: string }
        Returns: string
      }
      tracking_links_report: {
        Args: {
          p_channel?: string
          p_from?: string
          p_tenant_id: string
          p_to?: string
        }
        Returns: {
          active: boolean
          campaign_name: string
          channel: string
          click_to_contact_rate: number
          clicks: number
          code: string
          contacts: number
          deals_won: number
          name: string
          revenue: number
          short_url: string
          tracking_link_id: string
        }[]
      }
      transfer_conversation: {
        Args: {
          p_conversation_id: string
          p_reason?: string
          p_tenant_id: string
          p_to_member_id: string
        }
        Returns: Json
      }
      ultima_decisao_ia: {
        Args: { p_deal_ids: string[]; p_tenant_id: string }
        Returns: {
          confidence: number
          deal_id: string
          decidida_em: string
          from_stage_id: string
          moved: boolean
          outcome: string
          reasoning: string
          suggested_stage_id: string
        }[]
      }
      update_conversation_state: {
        Args: {
          p_action?: string
          p_context?: Json
          p_conversation_id: string
          p_new_state: string
        }
        Returns: {
          conversation_id: string
          created_at: string
          current_state: string
          id: string
          last_action: string | null
          last_action_at: string | null
          scheduling_context: Json | null
          tenant_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "conversation_states"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      update_nina_client_settings: {
        Args: {
          p_handoff_message: string
          p_off_hours_message: string
          p_sdr_name: string
          p_tenant_id: string
        }
        Returns: Json
      }
      update_reseller: {
        Args: { p_patch: Json; p_reseller_id: string; p_tenant_id: string }
        Returns: undefined
      }
      update_stage_ai_criteria: {
        Args: {
          p_criteria: string
          p_ia_atende: boolean
          p_is_ai_managed: boolean
          p_stage_id: string
        }
        Returns: Json
      }
      update_tenant_connection: {
        Args: { p_fields: Json; p_tenant_id: string }
        Returns: Json
      }
      update_tenant_qualification_questions: {
        Args: { p_questions: Json; p_tenant_id: string }
        Returns: Json
      }
      update_tenant_system_prompt: {
        Args: { p_prompt: string; p_tenant_id: string }
        Returns: Json
      }
      user_tenant_ids: { Args: { _user_id?: string }; Returns: string[] }
      uso_motivos_perda: {
        Args: { p_tenant_id: string }
        Returns: {
          is_active: boolean
          label: string
          lost_reason_id: string
          position: number
          system_key: string
          uso: number
        }[]
      }
      validar_atendimento: { Args: { p: Json }; Returns: Json }
      whoami_joias: {
        Args: never
        Returns: {
          edition: string
          has_resellers: boolean
          kind: string
          tenant_id: string
        }[]
      }
    }
    Enums: {
      app_role: "admin" | "user"
      appointment_type: "demo" | "meeting" | "support" | "followup"
      conversation_status: "nina" | "human" | "paused"
      member_role: "admin" | "manager" | "agent"
      member_status: "active" | "invited" | "disabled"
      message_from: "user" | "nina" | "human"
      message_status: "sent" | "delivered" | "read" | "failed" | "processing"
      message_type: "text" | "audio" | "image" | "document" | "video"
      queue_status: "pending" | "processing" | "completed" | "failed"
      team_assignment: "mateus" | "igor" | "fe" | "vendas" | "suporte"
      tenant_role: "owner" | "admin" | "agent" | "viewer"
      whatsapp_provider: "cloud_api" | "zapi" | "evolution" | "stub"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      app_role: ["admin", "user"],
      appointment_type: ["demo", "meeting", "support", "followup"],
      conversation_status: ["nina", "human", "paused"],
      member_role: ["admin", "manager", "agent"],
      member_status: ["active", "invited", "disabled"],
      message_from: ["user", "nina", "human"],
      message_status: ["sent", "delivered", "read", "failed", "processing"],
      message_type: ["text", "audio", "image", "document", "video"],
      queue_status: ["pending", "processing", "completed", "failed"],
      team_assignment: ["mateus", "igor", "fe", "vendas", "suporte"],
      tenant_role: ["owner", "admin", "agent", "viewer"],
      whatsapp_provider: ["cloud_api", "zapi", "evolution", "stub"],
    },
  },
} as const
