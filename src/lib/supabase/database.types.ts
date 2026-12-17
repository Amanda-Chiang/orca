
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "activity_days": {
                  Row: {
                    "beats": number,"day": string,"first_at": string,"last_at": string,"owner_id": string
                  }
                  Insert: {
                    "beats"?: number,"day": string,"first_at"?: string,"last_at"?: string,"owner_id": string
                  }
                  Update: {
                    "beats"?: number,"day"?: string,"first_at"?: string,"last_at"?: string,"owner_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"app_feedback": {
                  Row: {
                    "created_at": string,"dismissed": boolean,"id": string,"note": string | null,"owner_id": string,"page": string | null,"rating": string | null,"spot": string
                  }
                  Insert: {
                    "created_at"?: string,"dismissed"?: boolean,"id"?: string,"note"?: string | null,"owner_id": string,"page"?: string | null,"rating"?: string | null,"spot": string
                  }
                  Update: {
                    "created_at"?: string,"dismissed"?: boolean,"id"?: string,"note"?: string | null,"owner_id"?: string,"page"?: string | null,"rating"?: string | null,"spot"?: string
                  }
                  Relationships: [
                    
                  ]
                },"app_logs": {
                  Row: {
                    "at": string,"course_id": string | null,"event": string,"level": string,"log_id": string,"metadata": NonNullable<Json>,"provider": string | null,"reason": string | null,"request_id": string | null,"run_id": string | null,"source": string,"status": number | null,"user_id": string | null
                  }
                  Insert: {
                    "at"?: string,"course_id"?: string | null,"event": string,"level": string,"log_id"?: string,"metadata"?: NonNullable<Json>,"provider"?: string | null,"reason"?: string | null,"request_id"?: string | null,"run_id"?: string | null,"source": string,"status"?: number | null,"user_id"?: string | null
                  }
                  Update: {
                    "at"?: string,"course_id"?: string | null,"event"?: string,"level"?: string,"log_id"?: string,"metadata"?: NonNullable<Json>,"provider"?: string | null,"reason"?: string | null,"request_id"?: string | null,"run_id"?: string | null,"source"?: string,"status"?: number | null,"user_id"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"assessment_receipts": {
                  Row: {
                    "course_id": string,"event_id": string,"idempotency_key": string,"objective_id": string,"owner_id": string,"request_hash": string,"result": NonNullable<Json>
                  }
                  Insert: {
                    "course_id": string,"event_id": string,"idempotency_key": string,"objective_id": string,"owner_id": string,"request_hash": string,"result": NonNullable<Json>
                  }
                  Update: {
                    "course_id"?: string,"event_id"?: string,"idempotency_key"?: string,"objective_id"?: string,"owner_id"?: string,"request_hash"?: string,"result"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "assessment_receipts_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "assessment_receipts_event_id_fkey"
      columns: ["event_id"]
isOneToOne: true
      referencedRelation: "evidence_events"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "assessment_receipts_objective_id_course_id_fkey"
      columns: ["objective_id","course_id"]
isOneToOne: false
      referencedRelation: "objectives"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"calendar_events": {
                  Row: {
                    "course_id": string | null,"created_at": string,"date": string,"id": string,"kind": string,"material_id": string | null,"owner_id": string,"title": string
                  }
                  Insert: {
                    "course_id"?: string | null,"created_at"?: string,"date": string,"id": string,"kind": string,"material_id"?: string | null,"owner_id"?: string,"title": string
                  }
                  Update: {
                    "course_id"?: string | null,"created_at"?: string,"date"?: string,"id"?: string,"kind"?: string,"material_id"?: string | null,"owner_id"?: string,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "calendar_events_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "calendar_events_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"canvas_connections": {
                  Row: {
                    "base_url": string,"canvas_user": string | null,"created_at": string,"last_used_at": string | null,"owner_id": string,"token_enc": string
                  }
                  Insert: {
                    "base_url": string,"canvas_user"?: string | null,"created_at"?: string,"last_used_at"?: string | null,"owner_id": string,"token_enc": string
                  }
                  Update: {
                    "base_url"?: string,"canvas_user"?: string | null,"created_at"?: string,"last_used_at"?: string | null,"owner_id"?: string,"token_enc"?: string
                  }
                  Relationships: [
                    
                  ]
                },"canvas_links": {
                  Row: {
                    "canvas_id": string,"created_at": string,"kind": string,"orca_id": string,"owner_id": string
                  }
                  Insert: {
                    "canvas_id": string,"created_at"?: string,"kind": string,"orca_id": string,"owner_id": string
                  }
                  Update: {
                    "canvas_id"?: string,"created_at"?: string,"kind"?: string,"orca_id"?: string,"owner_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"connector_changes": {
                  Row: {
                    "after": NonNullable<Json>,"at": string,"before": NonNullable<Json>,"chat_id": string,"columns": (string)[],"course_id": string | null,"id": number,"op": string,"owner_id": string,"request_id": string | null,"row_id": string,"table_name": string,"tool": string | null
                  }
                  Insert: {
                    "after"?: NonNullable<Json>,"at"?: string,"before"?: NonNullable<Json>,"chat_id": string,"columns": (string)[],"course_id"?: string | null,"id"?: never,"op": string,"owner_id": string,"request_id"?: string | null,"row_id": string,"table_name": string,"tool"?: string | null
                  }
                  Update: {
                    "after"?: NonNullable<Json>,"at"?: string,"before"?: NonNullable<Json>,"chat_id"?: string,"columns"?: (string)[],"course_id"?: string | null,"id"?: never,"op"?: string,"owner_id"?: string,"request_id"?: string | null,"row_id"?: string,"table_name"?: string,"tool"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "connector_changes_chat_id_owner_id_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"connector_chats": {
                  Row: {
                    "client": string | null,"connector_token_id": string | null,"course_id": string | null,"external_id": string | null,"first_call_at": string,"id": string,"last_call_at": string,"off_at": string | null,"owner_id": string
                  }
                  Insert: {
                    "client"?: string | null,"connector_token_id"?: string | null,"course_id"?: string | null,"external_id"?: string | null,"first_call_at"?: string,"id"?: string,"last_call_at"?: string,"off_at"?: string | null,"owner_id": string
                  }
                  Update: {
                    "client"?: string | null,"connector_token_id"?: string | null,"course_id"?: string | null,"external_id"?: string | null,"first_call_at"?: string,"id"?: string,"last_call_at"?: string,"off_at"?: string | null,"owner_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "connector_chats_connector_token_id_owner_id_fkey"
      columns: ["connector_token_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_tokens"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "connector_chats_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"connector_tokens": {
                  Row: {
                    "created_at": string,"disconnected_at": string | null,"id": string,"last_used_at": string | null,"name": string,"owner_id": string,"token_hash": string
                  }
                  Insert: {
                    "created_at"?: string,"disconnected_at"?: string | null,"id"?: string,"last_used_at"?: string | null,"name": string,"owner_id": string,"token_hash": string
                  }
                  Update: {
                    "created_at"?: string,"disconnected_at"?: string | null,"id"?: string,"last_used_at"?: string | null,"name"?: string,"owner_id"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    
                  ]
                },"courses": {
                  Row: {
                    "chat_id": string | null,"created_at": string,"deleted_at": string | null,"id": string,"name": string,"orca_notes": string | null,"owner_id": string,"pos_x": number,"pos_y": number,"review_config": Json | null,"schedule": Json | null,"short": string,"slug": string,"structure_revision": number,"trail": string | null,"upload_sequence": number,"variant": string
                  }
                  Insert: {
                    "chat_id"?: string | null,"created_at"?: string,"deleted_at"?: string | null,"id": string,"name": string,"orca_notes"?: string | null,"owner_id"?: string,"pos_x": number,"pos_y": number,"review_config"?: Json | null,"schedule"?: Json | null,"short": string,"slug": string,"structure_revision"?: number,"trail"?: string | null,"upload_sequence"?: number,"variant": string
                  }
                  Update: {
                    "chat_id"?: string | null,"created_at"?: string,"deleted_at"?: string | null,"id"?: string,"name"?: string,"orca_notes"?: string | null,"owner_id"?: string,"pos_x"?: number,"pos_y"?: number,"review_config"?: Json | null,"schedule"?: Json | null,"short"?: string,"slug"?: string,"structure_revision"?: number,"trail"?: string | null,"upload_sequence"?: number,"variant"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "courses_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"evidence_events": {
                  Row: {
                    "assessment": Json | null,"at": string,"basis": string | null,"chat_id": string | null,"confidence": number | null,"course_id": string,"error_type": string | null,"flag_source": string | null,"grader": string | null,"grader_note": Json | null,"help": string | null,"id": string,"kind": string,"material_id": string | null,"note": string | null,"objective_id": string,"outcome": string | null,"owner_id": string,"page": number | null,"policy_version": number | null,"problem": string | null,"question_id": string | null,"session_id": string | null,"signal": string | null,"source": string | null,"tier": string | null,"topic_id": string
                  }
                  Insert: {
                    "assessment"?: Json | null,"at": string,"basis"?: string | null,"chat_id"?: string | null,"confidence"?: number | null,"course_id": string,"error_type"?: string | null,"flag_source"?: string | null,"grader"?: string | null,"grader_note"?: Json | null,"help"?: string | null,"id": string,"kind": string,"material_id"?: string | null,"note"?: string | null,"objective_id": string,"outcome"?: string | null,"owner_id": string,"page"?: number | null,"policy_version"?: number | null,"problem"?: string | null,"question_id"?: string | null,"session_id"?: string | null,"signal"?: string | null,"source"?: string | null,"tier"?: string | null,"topic_id": string
                  }
                  Update: {
                    "assessment"?: Json | null,"at"?: string,"basis"?: string | null,"chat_id"?: string | null,"confidence"?: number | null,"course_id"?: string,"error_type"?: string | null,"flag_source"?: string | null,"grader"?: string | null,"grader_note"?: Json | null,"help"?: string | null,"id"?: string,"kind"?: string,"material_id"?: string | null,"note"?: string | null,"objective_id"?: string,"outcome"?: string | null,"owner_id"?: string,"page"?: number | null,"policy_version"?: number | null,"problem"?: string | null,"question_id"?: string | null,"session_id"?: string | null,"signal"?: string | null,"source"?: string | null,"tier"?: string | null,"topic_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_events_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "evidence_events_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "evidence_events_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "evidence_events_objective_id_course_id_fkey"
      columns: ["objective_id","course_id"]
isOneToOne: false
      referencedRelation: "objectives"
      referencedColumns: ["id","course_id"]
    },{
      foreignKeyName: "evidence_events_question_id_owner_id_fkey"
      columns: ["question_id","owner_id"]
isOneToOne: false
      referencedRelation: "questions"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "evidence_events_topic_id_course_id_fkey"
      columns: ["topic_id","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"exams": {
                  Row: {
                    "chat_id": string | null,"course_id": string,"cramming": boolean,"created_at": string,"date": string,"id": string,"owner_id": string,"scope": Json | null,"title": string,"topic_ids": (string)[]
                  }
                  Insert: {
                    "chat_id"?: string | null,"course_id": string,"cramming"?: boolean,"created_at"?: string,"date": string,"id": string,"owner_id"?: string,"scope"?: Json | null,"title": string,"topic_ids"?: (string)[]
                  }
                  Update: {
                    "chat_id"?: string | null,"course_id"?: string,"cramming"?: boolean,"created_at"?: string,"date"?: string,"id"?: string,"owner_id"?: string,"scope"?: Json | null,"title"?: string,"topic_ids"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "exams_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "exams_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"google_connections": {
                  Row: {
                    "broken_at": string | null,"calendar_error": string | null,"calendar_id": string | null,"calendar_since": string | null,"calendar_synced_at": string | null,"created_at": string,"google_email": string | null,"last_used_at": string | null,"owner_id": string,"refresh_token_enc": string,"scopes": (string)[]
                  }
                  Insert: {
                    "broken_at"?: string | null,"calendar_error"?: string | null,"calendar_id"?: string | null,"calendar_since"?: string | null,"calendar_synced_at"?: string | null,"created_at"?: string,"google_email"?: string | null,"last_used_at"?: string | null,"owner_id": string,"refresh_token_enc": string,"scopes"?: (string)[]
                  }
                  Update: {
                    "broken_at"?: string | null,"calendar_error"?: string | null,"calendar_id"?: string | null,"calendar_since"?: string | null,"calendar_synced_at"?: string | null,"created_at"?: string,"google_email"?: string | null,"last_used_at"?: string | null,"owner_id"?: string,"refresh_token_enc"?: string,"scopes"?: (string)[]
                  }
                  Relationships: [
                    
                  ]
                },"grade_assessments": {
                  Row: {
                    "course_id": string,"created_at": string,"help": string,"id": string,"judgment": NonNullable<Json>,"model": string,"objective_id": string,"outcome": string,"owner_id": string,"question_id": string,"response_hash": string,"revision": number
                  }
                  Insert: {
                    "course_id": string,"created_at"?: string,"help": string,"id": string,"judgment": NonNullable<Json>,"model": string,"objective_id": string,"outcome": string,"owner_id": string,"question_id": string,"response_hash": string,"revision": number
                  }
                  Update: {
                    "course_id"?: string,"created_at"?: string,"help"?: string,"id"?: string,"judgment"?: NonNullable<Json>,"model"?: string,"objective_id"?: string,"outcome"?: string,"owner_id"?: string,"question_id"?: string,"response_hash"?: string,"revision"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "grade_assessments_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"material_pages": {
                  Row: {
                    "material_id": string,"n": number,"owner_id": string,"source": string,"text": string
                  }
                  Insert: {
                    "material_id": string,"n": number,"owner_id"?: string,"source"?: string,"text": string
                  }
                  Update: {
                    "material_id"?: string,"n"?: number,"owner_id"?: string,"source"?: string,"text"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "material_pages_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"materials": {
                  Row: {
                    "assigned": string | null,"chat_id": string | null,"content_hash": string | null,"course_id": string,"created_at": string,"due": string | null,"error": string | null,"filename": string,"handwritten": boolean,"held_back": boolean,"hidden_text": Json | null,"id": string,"mime": string | null,"owner_id": string,"reading_since": string | null,"reflect": boolean,"reflection": Json | null,"size_bytes": number | null,"status": string,"storage_path": string | null,"stored_whole": boolean,"type": string
                  }
                  Insert: {
                    "assigned"?: string | null,"chat_id"?: string | null,"content_hash"?: string | null,"course_id": string,"created_at"?: string,"due"?: string | null,"error"?: string | null,"filename": string,"handwritten"?: boolean,"held_back"?: boolean,"hidden_text"?: Json | null,"id": string,"mime"?: string | null,"owner_id"?: string,"reading_since"?: string | null,"reflect"?: boolean,"reflection"?: Json | null,"size_bytes"?: number | null,"status"?: string,"storage_path"?: string | null,"stored_whole"?: boolean,"type": string
                  }
                  Update: {
                    "assigned"?: string | null,"chat_id"?: string | null,"content_hash"?: string | null,"course_id"?: string,"created_at"?: string,"due"?: string | null,"error"?: string | null,"filename"?: string,"handwritten"?: boolean,"held_back"?: boolean,"hidden_text"?: Json | null,"id"?: string,"mime"?: string | null,"owner_id"?: string,"reading_since"?: string | null,"reflect"?: boolean,"reflection"?: Json | null,"size_bytes"?: number | null,"status"?: string,"storage_path"?: string | null,"stored_whole"?: boolean,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "materials_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "materials_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"model_usage": {
                  Row: {
                    "at": string,"attempt_id": string | null,"cache_read_tokens": number,"cache_write_tokens": number,"cost_usd": number,"duration_ms": number | null,"id": string,"input_tokens": number,"kind": string,"model": string,"output_tokens": number,"owner_id": string,"phase": string | null,"run_id": string | null,"step": string | null
                  }
                  Insert: {
                    "at"?: string,"attempt_id"?: string | null,"cache_read_tokens"?: number,"cache_write_tokens"?: number,"cost_usd": number,"duration_ms"?: number | null,"id"?: string,"input_tokens": number,"kind": string,"model": string,"output_tokens": number,"owner_id": string,"phase"?: string | null,"run_id"?: string | null,"step"?: string | null
                  }
                  Update: {
                    "at"?: string,"attempt_id"?: string | null,"cache_read_tokens"?: number,"cache_write_tokens"?: number,"cost_usd"?: number,"duration_ms"?: number | null,"id"?: string,"input_tokens"?: number,"kind"?: string,"model"?: string,"output_tokens"?: number,"owner_id"?: string,"phase"?: string | null,"run_id"?: string | null,"step"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"notion_connections": {
                  Row: {
                    "bot_name": string | null,"created_at": string,"last_used_at": string | null,"owner_id": string,"token_enc": string,"workspace_name": string | null
                  }
                  Insert: {
                    "bot_name"?: string | null,"created_at"?: string,"last_used_at"?: string | null,"owner_id": string,"token_enc": string,"workspace_name"?: string | null
                  }
                  Update: {
                    "bot_name"?: string | null,"created_at"?: string,"last_used_at"?: string | null,"owner_id"?: string,"token_enc"?: string,"workspace_name"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"notion_links": {
                  Row: {
                    "created_at": string,"material_id": string,"owner_id": string,"page_id": string
                  }
                  Insert: {
                    "created_at"?: string,"material_id": string,"owner_id": string,"page_id": string
                  }
                  Update: {
                    "created_at"?: string,"material_id"?: string,"owner_id"?: string,"page_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"objective_state": {
                  Row: {
                    "accumulator": Json | null,"course_id": string,"last_event_at": string | null,"objective_id": string,"owner_id": string,"rules_version": number | null,"stale": boolean,"updated_at": string,"version": number
                  }
                  Insert: {
                    "accumulator"?: Json | null,"course_id": string,"last_event_at"?: string | null,"objective_id": string,"owner_id": string,"rules_version"?: number | null,"stale"?: boolean,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "accumulator"?: Json | null,"course_id"?: string,"last_event_at"?: string | null,"objective_id"?: string,"owner_id"?: string,"rules_version"?: number | null,"stale"?: boolean,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "objective_state_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "objective_state_objective_id_course_id_fkey"
      columns: ["objective_id","course_id"]
isOneToOne: false
      referencedRelation: "objectives"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"objectives": {
                  Row: {
                    "added_by": string | null,"archived_with_material": boolean,"archived_with_topic": boolean,"chat_id": string | null,"course_id": string,"created_at": string,"description": string,"id": string,"material_id": string | null,"merged_into": string | null,"name": string,"origin": string,"owner_id": string,"review": string,"run_id": string | null,"signals": NonNullable<Json>,"topic_id": string,"uncertain": Json | null
                  }
                  Insert: {
                    "added_by"?: string | null,"archived_with_material"?: boolean,"archived_with_topic"?: boolean,"chat_id"?: string | null,"course_id": string,"created_at"?: string,"description": string,"id": string,"material_id"?: string | null,"merged_into"?: string | null,"name": string,"origin": string,"owner_id"?: string,"review": string,"run_id"?: string | null,"signals"?: NonNullable<Json>,"topic_id": string,"uncertain"?: Json | null
                  }
                  Update: {
                    "added_by"?: string | null,"archived_with_material"?: boolean,"archived_with_topic"?: boolean,"chat_id"?: string | null,"course_id"?: string,"created_at"?: string,"description"?: string,"id"?: string,"material_id"?: string | null,"merged_into"?: string | null,"name"?: string,"origin"?: string,"owner_id"?: string,"review"?: string,"run_id"?: string | null,"signals"?: NonNullable<Json>,"topic_id"?: string,"uncertain"?: Json | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "objectives_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "objectives_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "objectives_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "objectives_merged_into_course_id_fkey"
      columns: ["merged_into","course_id"]
isOneToOne: false
      referencedRelation: "objectives"
      referencedColumns: ["id","course_id"]
    },{
      foreignKeyName: "objectives_run_id_owner_id_fkey"
      columns: ["run_id","owner_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "objectives_topic_id_course_id_fkey"
      columns: ["topic_id","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"pipeline_call_reservations": {
                  Row: {
                    "created_at": string,"day_start": string,"id": string,"kind": string | null,"lease_until": string,"owner_id": string,"run_id": string | null,"state": string,"task_id": string | null,"task_token": string | null,"tokens": number,"usd": number,"utc_start": string
                  }
                  Insert: {
                    "created_at"?: string,"day_start": string,"id": string,"kind"?: string | null,"lease_until": string,"owner_id": string,"run_id"?: string | null,"state"?: string,"task_id"?: string | null,"task_token"?: string | null,"tokens": number,"usd": number,"utc_start": string
                  }
                  Update: {
                    "created_at"?: string,"day_start"?: string,"id"?: string,"kind"?: string | null,"lease_until"?: string,"owner_id"?: string,"run_id"?: string | null,"state"?: string,"task_id"?: string | null,"task_token"?: string | null,"tokens"?: number,"usd"?: number,"utc_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_call_reservations_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_call_reservations_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "pipeline_tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_canvas_sessions": {
                  Row: {
                    "canvas_course_id": string,"course_id": string,"created_at": string,"id": string,"owner_id": string,"site": string,"summary": NonNullable<Json>
                  }
                  Insert: {
                    "canvas_course_id": string,"course_id": string,"created_at"?: string,"id": string,"owner_id": string,"site": string,"summary": NonNullable<Json>
                  }
                  Update: {
                    "canvas_course_id"?: string,"course_id"?: string,"created_at"?: string,"id"?: string,"owner_id"?: string,"site"?: string,"summary"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_canvas_sessions_course_id_fkey"
      columns: ["course_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_control": {
                  Row: {
                    "enabled": boolean,"id": boolean
                  }
                  Insert: {
                    "enabled"?: boolean,"id"?: boolean
                  }
                  Update: {
                    "enabled"?: boolean,"id"?: boolean
                  }
                  Relationships: [
                    
                  ]
                },"pipeline_flag_intents": {
                  Row: {
                    "event": NonNullable<Json>,"id": string,"owner_id": string,"recorded": boolean,"task_id": string
                  }
                  Insert: {
                    "event": NonNullable<Json>,"id": string,"owner_id": string,"recorded"?: boolean,"task_id": string
                  }
                  Update: {
                    "event"?: NonNullable<Json>,"id"?: string,"owner_id"?: string,"recorded"?: boolean,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_flag_intents_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "pipeline_tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_items": {
                  Row: {
                    "batch_id": string,"course_id": string,"created_at": string,"error": string | null,"expires_at": string,"id": string,"material_id": string | null,"metadata": NonNullable<Json>,"name": string,"owner_id": string,"paused": boolean,"rate_charged": boolean,"run_id": string | null,"sequence": number,"source": string,"state": string
                  }
                  Insert: {
                    "batch_id": string,"course_id": string,"created_at"?: string,"error"?: string | null,"expires_at"?: string,"id": string,"material_id"?: string | null,"metadata"?: NonNullable<Json>,"name": string,"owner_id": string,"paused"?: boolean,"rate_charged"?: boolean,"run_id"?: string | null,"sequence": number,"source": string,"state"?: string
                  }
                  Update: {
                    "batch_id"?: string,"course_id"?: string,"created_at"?: string,"error"?: string | null,"expires_at"?: string,"id"?: string,"material_id"?: string | null,"metadata"?: NonNullable<Json>,"name"?: string,"owner_id"?: string,"paused"?: boolean,"rate_charged"?: boolean,"run_id"?: string | null,"sequence"?: number,"source"?: string,"state"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_items_course_id_fkey"
      columns: ["course_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_items_material_id_fkey"
      columns: ["material_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_items_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_page_charges": {
                  Row: {
                    "day_start": string,"material_id": string,"owner_id": string,"pages": number
                  }
                  Insert: {
                    "day_start": string,"material_id": string,"owner_id": string,"pages": number
                  }
                  Update: {
                    "day_start"?: string,"material_id"?: string,"owner_id"?: string,"pages"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_page_charges_material_id_fkey"
      columns: ["material_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_question_claims": {
                  Row: {
                    "baseline": number,"deep": boolean,"lease_until": string,"need": number,"objective_id": string,"owner_id": string,"run_id": string,"token": string
                  }
                  Insert: {
                    "baseline": number,"deep": boolean,"lease_until": string,"need": number,"objective_id": string,"owner_id": string,"run_id": string,"token": string
                  }
                  Update: {
                    "baseline"?: number,"deep"?: boolean,"lease_until"?: string,"need"?: number,"objective_id"?: string,"owner_id"?: string,"run_id"?: string,"token"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_question_claims_objective_id_fkey"
      columns: ["objective_id"]
isOneToOne: false
      referencedRelation: "objectives"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_question_claims_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_results": {
                  Row: {
                    "created_at": string,"input_hash": string,"result": NonNullable<Json>,"task_id": string
                  }
                  Insert: {
                    "created_at"?: string,"input_hash": string,"result": NonNullable<Json>,"task_id": string
                  }
                  Update: {
                    "created_at"?: string,"input_hash"?: string,"result"?: NonNullable<Json>,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_results_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "pipeline_tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_runs": {
                  Row: {
                    "at": string,"course_id": string,"deep_minutes": number | null,"dropped": NonNullable<Json>,"error": string | null,"execution_token": string | null,"hidden_text": Json | null,"id": string,"job_id": string | null,"kind": string,"material_id": string | null,"model": string,"objective_ids": (string)[],"objectives_attached": (string)[],"objectives_created": (string)[],"owner_id": string,"phase": string | null,"progress": Json | null,"protocol_version": number,"question_ids": (string)[],"questions_added": number,"security": Json | null,"started_at": string | null,"status": string,"structure_committed_at": string | null,"topics_created": (string)[]
                  }
                  Insert: {
                    "at": string,"course_id": string,"deep_minutes"?: number | null,"dropped"?: NonNullable<Json>,"error"?: string | null,"execution_token"?: string | null,"hidden_text"?: Json | null,"id": string,"job_id"?: string | null,"kind": string,"material_id"?: string | null,"model": string,"objective_ids"?: (string)[],"objectives_attached"?: (string)[],"objectives_created"?: (string)[],"owner_id"?: string,"phase"?: string | null,"progress"?: Json | null,"protocol_version"?: number,"question_ids"?: (string)[],"questions_added"?: number,"security"?: Json | null,"started_at"?: string | null,"status"?: string,"structure_committed_at"?: string | null,"topics_created"?: (string)[]
                  }
                  Update: {
                    "at"?: string,"course_id"?: string,"deep_minutes"?: number | null,"dropped"?: NonNullable<Json>,"error"?: string | null,"execution_token"?: string | null,"hidden_text"?: Json | null,"id"?: string,"job_id"?: string | null,"kind"?: string,"material_id"?: string | null,"model"?: string,"objective_ids"?: (string)[],"objectives_attached"?: (string)[],"objectives_created"?: (string)[],"owner_id"?: string,"phase"?: string | null,"progress"?: Json | null,"protocol_version"?: number,"question_ids"?: (string)[],"questions_added"?: number,"security"?: Json | null,"started_at"?: string | null,"status"?: string,"structure_committed_at"?: string | null,"topics_created"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_runs_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "pipeline_runs_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"pipeline_source_claims": {
                  Row: {
                    "course_id": string,"item_id": string,"owner_id": string,"source_key": string
                  }
                  Insert: {
                    "course_id": string,"item_id": string,"owner_id": string,"source_key": string
                  }
                  Update: {
                    "course_id"?: string,"item_id"?: string,"owner_id"?: string,"source_key"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_source_claims_course_id_fkey"
      columns: ["course_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_source_claims_item_id_fkey"
      columns: ["item_id"]
isOneToOne: false
      referencedRelation: "pipeline_items"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_tasks": {
                  Row: {
                    "attempts": number,"available_at": string,"checkpoint": Json | null,"course_id": string,"created_at": string,"epoch": number,"error": string | null,"finished_at": string | null,"id": string,"lease_until": string | null,"material_id": string,"owner_id": string,"phase": string,"revision": number | null,"run_id": string,"started_at": string | null,"state": string,"token": string | null
                  }
                  Insert: {
                    "attempts"?: number,"available_at"?: string,"checkpoint"?: Json | null,"course_id": string,"created_at"?: string,"epoch"?: number,"error"?: string | null,"finished_at"?: string | null,"id"?: string,"lease_until"?: string | null,"material_id": string,"owner_id": string,"phase": string,"revision"?: number | null,"run_id": string,"started_at"?: string | null,"state"?: string,"token"?: string | null
                  }
                  Update: {
                    "attempts"?: number,"available_at"?: string,"checkpoint"?: Json | null,"course_id"?: string,"created_at"?: string,"epoch"?: number,"error"?: string | null,"finished_at"?: string | null,"id"?: string,"lease_until"?: string | null,"material_id"?: string,"owner_id"?: string,"phase"?: string,"revision"?: number | null,"run_id"?: string,"started_at"?: string | null,"state"?: string,"token"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_tasks_course_id_fkey"
      columns: ["course_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_tasks_material_id_fkey"
      columns: ["material_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_tasks_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_warmups": {
                  Row: {
                    "course_id": string,"run_id": string,"targets": NonNullable<Json>
                  }
                  Insert: {
                    "course_id": string,"run_id": string,"targets": NonNullable<Json>
                  }
                  Update: {
                    "course_id"?: string,"run_id"?: string,"targets"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_warmups_course_id_fkey"
      columns: ["course_id"]
isOneToOne: true
      referencedRelation: "courses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pipeline_warmups_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_writer_results": {
                  Row: {
                    "created_at": string,"input_hash": string,"result": NonNullable<Json>,"run_id": string
                  }
                  Insert: {
                    "created_at"?: string,"input_hash": string,"result": NonNullable<Json>,"run_id": string
                  }
                  Update: {
                    "created_at"?: string,"input_hash"?: string,"result"?: NonNullable<Json>,"run_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_writer_results_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "pipeline_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"problem_attempts": {
                  Row: {
                    "at": string,"chat_id": string | null,"cold": boolean,"course_id": string,"error_note": string | null,"exam_id": string,"id": string,"minutes": number | null,"mock_material_id": string | null,"out_of": number | null,"outcome": string,"owner_id": string,"points": number | null,"type_id": string
                  }
                  Insert: {
                    "at"?: string,"chat_id"?: string | null,"cold"?: boolean,"course_id": string,"error_note"?: string | null,"exam_id": string,"id"?: string,"minutes"?: number | null,"mock_material_id"?: string | null,"out_of"?: number | null,"outcome": string,"owner_id": string,"points"?: number | null,"type_id": string
                  }
                  Update: {
                    "at"?: string,"chat_id"?: string | null,"cold"?: boolean,"course_id"?: string,"error_note"?: string | null,"exam_id"?: string,"id"?: string,"minutes"?: number | null,"mock_material_id"?: string | null,"out_of"?: number | null,"outcome"?: string,"owner_id"?: string,"points"?: number | null,"type_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "problem_attempts_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "problem_attempts_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "avatar": string,"calendar_feed_token": string | null,"created_at": string,"default_review_config": Json | null,"is_admin": boolean,"last_active_at": string | null,"marker_notes": string | null,"name": string | null,"onboarded": boolean,"onboarding": NonNullable<Json>,"orca_notes": string | null,"owner_id": string,"timezone": string
                  }
                  Insert: {
                    "avatar"?: string,"calendar_feed_token"?: string | null,"created_at"?: string,"default_review_config"?: Json | null,"is_admin"?: boolean,"last_active_at"?: string | null,"marker_notes"?: string | null,"name"?: string | null,"onboarded"?: boolean,"onboarding"?: NonNullable<Json>,"orca_notes"?: string | null,"owner_id": string,"timezone"?: string
                  }
                  Update: {
                    "avatar"?: string,"calendar_feed_token"?: string | null,"created_at"?: string,"default_review_config"?: Json | null,"is_admin"?: boolean,"last_active_at"?: string | null,"marker_notes"?: string | null,"name"?: string | null,"onboarded"?: boolean,"onboarding"?: NonNullable<Json>,"orca_notes"?: string | null,"owner_id"?: string,"timezone"?: string
                  }
                  Relationships: [
                    
                  ]
                },"question_feedback": {
                  Row: {
                    "course_id": string,"created_at": string,"note": string | null,"owner_id": string,"question_id": string,"rating": string,"reason": string | null,"updated_at": string
                  }
                  Insert: {
                    "course_id": string,"created_at"?: string,"note"?: string | null,"owner_id"?: string,"question_id": string,"rating": string,"reason"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "course_id"?: string,"created_at"?: string,"note"?: string | null,"owner_id"?: string,"question_id"?: string,"rating"?: string,"reason"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "question_feedback_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "question_feedback_question_id_owner_id_fkey"
      columns: ["question_id","owner_id"]
isOneToOne: false
      referencedRelation: "questions"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"questions": {
                  Row: {
                    "anchor": Json | null,"answer": number,"chat_id": string | null,"course_id": string,"created_at": string,"deep": boolean,"exact": (string)[] | null,"explanation": string,"figure": Json | null,"hints": (string)[] | null,"id": string,"kind": string,"material_id": string | null,"objective_id": string,"option_notes": (string)[] | null,"options": (string)[],"owner_id": string,"prompt": string,"rubric": Json | null,"sort_order": number,"source": string,"table": Json | null,"tier": string | null,"topic_id": string,"topic_name": string,"unanchored": boolean
                  }
                  Insert: {
                    "anchor"?: Json | null,"answer": number,"chat_id"?: string | null,"course_id": string,"created_at"?: string,"deep"?: boolean,"exact"?: (string)[] | null,"explanation": string,"figure"?: Json | null,"hints"?: (string)[] | null,"id": string,"kind": string,"material_id"?: string | null,"objective_id": string,"option_notes"?: (string)[] | null,"options"?: (string)[],"owner_id"?: string,"prompt": string,"rubric"?: Json | null,"sort_order": number,"source"?: string,"table"?: Json | null,"tier"?: string | null,"topic_id": string,"topic_name": string,"unanchored"?: boolean
                  }
                  Update: {
                    "anchor"?: Json | null,"answer"?: number,"chat_id"?: string | null,"course_id"?: string,"created_at"?: string,"deep"?: boolean,"exact"?: (string)[] | null,"explanation"?: string,"figure"?: Json | null,"hints"?: (string)[] | null,"id"?: string,"kind"?: string,"material_id"?: string | null,"objective_id"?: string,"option_notes"?: (string)[] | null,"options"?: (string)[],"owner_id"?: string,"prompt"?: string,"rubric"?: Json | null,"sort_order"?: number,"source"?: string,"table"?: Json | null,"tier"?: string | null,"topic_id"?: string,"topic_name"?: string,"unanchored"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "questions_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "questions_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "questions_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "questions_objective_id_course_id_fkey"
      columns: ["objective_id","course_id"]
isOneToOne: false
      referencedRelation: "objectives"
      referencedColumns: ["id","course_id"]
    },{
      foreignKeyName: "questions_topic_id_course_id_fkey"
      columns: ["topic_id","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"rate_limits": {
                  Row: {
                    "action": string,"count": number,"owner_id": string,"window_start": string
                  }
                  Insert: {
                    "action": string,"count"?: number,"owner_id": string,"window_start": string
                  }
                  Update: {
                    "action"?: string,"count"?: number,"owner_id"?: string,"window_start"?: string
                  }
                  Relationships: [
                    
                  ]
                },"relations": {
                  Row: {
                    "anchor": Json | null,"course_id": string,"created_at": string,"from_topic": string,"id": string,"material_id": string | null,"owner_id": string,"reason": string | null,"review": string,"to_topic": string,"type": string
                  }
                  Insert: {
                    "anchor"?: Json | null,"course_id": string,"created_at"?: string,"from_topic": string,"id": string,"material_id"?: string | null,"owner_id"?: string,"reason"?: string | null,"review": string,"to_topic": string,"type": string
                  }
                  Update: {
                    "anchor"?: Json | null,"course_id"?: string,"created_at"?: string,"from_topic"?: string,"id"?: string,"material_id"?: string | null,"owner_id"?: string,"reason"?: string | null,"review"?: string,"to_topic"?: string,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "relations_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "relations_from_topic_course_id_fkey"
      columns: ["from_topic","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    },{
      foreignKeyName: "relations_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "relations_to_topic_course_id_fkey"
      columns: ["to_topic","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"security_events": {
                  Row: {
                    "at": string,"check": string,"id": string,"kind": string,"material_id": string | null,"owner_id": string,"question_id": string | null,"quote": string,"run_id": string | null,"severity": string
                  }
                  Insert: {
                    "at"?: string,"check": string,"id"?: string,"kind": string,"material_id"?: string | null,"owner_id": string,"question_id"?: string | null,"quote": string,"run_id"?: string | null,"severity"?: string
                  }
                  Update: {
                    "at"?: string,"check"?: string,"id"?: string,"kind"?: string,"material_id"?: string | null,"owner_id"?: string,"question_id"?: string | null,"quote"?: string,"run_id"?: string | null,"severity"?: string
                  }
                  Relationships: [
                    
                  ]
                },"session_progress": {
                  Row: {
                    "correct": number,"course_id": string,"items": NonNullable<Json>,"kind": string,"missed": (string)[],"owner_id": string,"position": number,"seconds": number,"session_id": string,"skipped": number,"title": string,"ungraded": number,"updated_at": string
                  }
                  Insert: {
                    "correct"?: number,"course_id": string,"items": NonNullable<Json>,"kind": string,"missed"?: (string)[],"owner_id"?: string,"position": number,"seconds"?: number,"session_id": string,"skipped"?: number,"title": string,"ungraded"?: number,"updated_at"?: string
                  }
                  Update: {
                    "correct"?: number,"course_id"?: string,"items"?: NonNullable<Json>,"kind"?: string,"missed"?: (string)[],"owner_id"?: string,"position"?: number,"seconds"?: number,"session_id"?: string,"skipped"?: number,"title"?: string,"ungraded"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "session_progress_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"session_results": {
                  Row: {
                    "correct": number,"course_id": string,"finished_at": string,"id": string,"mode": string,"owner_id": string,"seconds": number,"session_id": string,"topic_id": string | null,"total": number
                  }
                  Insert: {
                    "correct": number,"course_id": string,"finished_at"?: string,"id"?: string,"mode": string,"owner_id"?: string,"seconds": number,"session_id": string,"topic_id"?: string | null,"total": number
                  }
                  Update: {
                    "correct"?: number,"course_id"?: string,"finished_at"?: string,"id"?: string,"mode"?: string,"owner_id"?: string,"seconds"?: number,"session_id"?: string,"topic_id"?: string | null,"total"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "session_results_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "session_results_topic_id_course_id_fkey"
      columns: ["topic_id","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    }
                  ]
                },"study_sessions": {
                  Row: {
                    "at": string,"bookmark": string | null,"chat_id": string | null,"course_id": string,"day": string,"exam_id": string | null,"id": string,"minutes": number,"next_steps": NonNullable<Json>,"owner_id": string,"summary": string,"worked": NonNullable<Json>
                  }
                  Insert: {
                    "at"?: string,"bookmark"?: string | null,"chat_id"?: string | null,"course_id": string,"day": string,"exam_id"?: string | null,"id"?: string,"minutes": number,"next_steps"?: NonNullable<Json>,"owner_id": string,"summary": string,"worked"?: NonNullable<Json>
                  }
                  Update: {
                    "at"?: string,"bookmark"?: string | null,"chat_id"?: string | null,"course_id"?: string,"day"?: string,"exam_id"?: string | null,"id"?: string,"minutes"?: number,"next_steps"?: NonNullable<Json>,"owner_id"?: string,"summary"?: string,"worked"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "study_sessions_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "study_sessions_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"study_timers": {
                  Row: {
                    "chat_id": string | null,"course_id": string,"ended_at": string | null,"exam_id": string | null,"id": string,"owner_id": string,"started_at": string
                  }
                  Insert: {
                    "chat_id"?: string | null,"course_id": string,"ended_at"?: string | null,"exam_id"?: string | null,"id"?: string,"owner_id": string,"started_at"?: string
                  }
                  Update: {
                    "chat_id"?: string | null,"course_id"?: string,"ended_at"?: string | null,"exam_id"?: string | null,"id"?: string,"owner_id"?: string,"started_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "study_timers_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "study_timers_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    }
                  ]
                },"topics": {
                  Row: {
                    "added_by": string | null,"archived_with_material": boolean,"chat_id": string | null,"course_id": string,"created_at": string,"id": string,"material_id": string | null,"merged_into": string | null,"name": string,"owner_id": string,"pos_x": number,"pos_y": number,"review": string,"sort_order": number,"source": NonNullable<Json>,"summary": string | null,"uncertain": Json | null
                  }
                  Insert: {
                    "added_by"?: string | null,"archived_with_material"?: boolean,"chat_id"?: string | null,"course_id": string,"created_at"?: string,"id": string,"material_id"?: string | null,"merged_into"?: string | null,"name": string,"owner_id"?: string,"pos_x": number,"pos_y": number,"review": string,"sort_order": number,"source"?: NonNullable<Json>,"summary"?: string | null,"uncertain"?: Json | null
                  }
                  Update: {
                    "added_by"?: string | null,"archived_with_material"?: boolean,"chat_id"?: string | null,"course_id"?: string,"created_at"?: string,"id"?: string,"material_id"?: string | null,"merged_into"?: string | null,"name"?: string,"owner_id"?: string,"pos_x"?: number,"pos_y"?: number,"review"?: string,"sort_order"?: number,"source"?: NonNullable<Json>,"summary"?: string | null,"uncertain"?: Json | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "topics_chat_fkey"
      columns: ["chat_id","owner_id"]
isOneToOne: false
      referencedRelation: "connector_chats"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "topics_course_id_owner_id_fkey"
      columns: ["course_id","owner_id"]
isOneToOne: false
      referencedRelation: "courses"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "topics_material_id_owner_id_fkey"
      columns: ["material_id","owner_id"]
isOneToOne: false
      referencedRelation: "materials"
      referencedColumns: ["id","owner_id"]
    },{
      foreignKeyName: "topics_merged_into_course_id_fkey"
      columns: ["merged_into","course_id"]
isOneToOne: false
      referencedRelation: "topics"
      referencedColumns: ["id","course_id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "add_material_with_pages":
{ Args: { "material": Json,"pages": Json }; Returns: {
              "assigned": string | null,
"chat_id": string | null,
"content_hash": string | null,
"course_id": string,
"created_at": string,
"due": string | null,
"error": string | null,
"filename": string,
"handwritten": boolean,
"held_back": boolean,
"hidden_text": Json | null,
"id": string,
"mime": string | null,
"owner_id": string,
"reading_since": string | null,
"reflect": boolean,
"reflection": Json | null,
"size_bytes": number | null,
"status": string,
"storage_path": string | null,
"stored_whole": boolean,
"type": string
            }
                          SetofOptions: {
        from: "*"
        to: "materials"
        isOneToOne: true
        isSetofReturn: false
      } },
"admin_activity_summary":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_app_feedback":
{ Args: { "p_limit": number,"p_offset": number }; Returns: Json
                           },
"admin_feedback":
{ Args: { "down_only"?: boolean,"lim"?: number,"off"?: number,"owner"?: string,"reason"?: string }; Returns: Json
                           },
"admin_feedback_counts":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_log_summary":
{ Args: { "p_now"?: string }; Returns: Json
                           },
"admin_overview":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_spend":
{ Args: { "days"?: number,"owner"?: string }; Returns: Json
                           },
"admin_user_activity":
{ Args: { "uid": string }; Returns: Json
                           },
"admin_user_courses":
{ Args: { "uid": string }; Returns: Json
                           },
"admin_user_evidence":
{ Args: { "lim"?: number,"off"?: number,"uid": string }; Returns: Json
                           },
"admin_user_uploads":
{ Args: { "uid": string }; Returns: Json
                           },
"admin_users":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"app_feedback_spots":
{ Args: { "p_owner": string }; Returns: Json
                           },
"commit_slide_flags":
{ Args: { "course": string,"material": string,"owner": string,"revision": number,"structure": Json,"writes": Json }; Returns: undefined
                           },
"course_structure":
{ Args: { "course": string,"owner": string }; Returns: Json
                           },
"hit_rate_limit":
{ Args: { "action": string,"max_hits": number,"owner": string,"window_seconds": number }; Returns: Json
                           },
"my_data":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"pipeline_admit":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_attach":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_backfill":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_budget":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_cached":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_canvas_claim":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_canvas_finish":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_canvas_session":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_canvas_summary":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_charge_item":
{ Args: { "payload": Json }; Returns: boolean
                           },
"pipeline_checkpoint":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_claim":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_claim_questions":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_claim_run":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_cleanup":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_commit_questions":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_commit_structure":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_control_run":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_enable":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_end_run":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_fail":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_finish":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_flags":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_ingestion":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_pages":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_prompt_key":
{ Args: { "prompt": string }; Returns: string
                           },
"pipeline_record_flag":
{ Args: { "payload": Json }; Returns: boolean
                           },
"pipeline_recoverable":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_remove_material":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_reserve_call":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_settle_call":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_snapshot":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_task":
{ Args: { "payload": Json }; Returns: Json
                           },
"pipeline_writer_result":
{ Args: { "payload": Json }; Returns: Json
                           },
"record_app_feedback":
{ Args: { "p_dismissed": boolean,"p_note": string,"p_owner": string,"p_page": string,"p_rating": string,"p_spot": string }; Returns: string
                           },
"record_assessment":
{ Args: { "accumulator": Json,"event": Json,"expected_version": number,"owner": string,"request_hash": string,"result": Json,"rules_version": number }; Returns: Json
                           },
"record_evidence":
{ Args: { "accumulator": Json,"event": Json,"expected_version": number,"objective": string,"owner": string,"rules_version": number }; Returns: boolean
                           },
"save_snapshot":
{ Args: { "accumulator": Json,"expected_version": number,"objective": string,"owner": string,"rules_version": number }; Returns: boolean
                           },
"save_structure":
{ Args: { "course": string,"revision"?: number,"rows": Json }; Returns: undefined
                           },
"save_structure_rows":
{ Args: { "course": string,"rows": Json }; Returns: undefined
                           },
"slide_flags_context":
{ Args: { "course": string,"event_ids": (string)[],"material": string,"owner": string }; Returns: Json
                           },
"touch_activity":
{ Args: { "p_owner": string }; Returns: undefined
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
