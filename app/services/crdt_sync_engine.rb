# frozen_string_literal: true

class CrdtSyncEngine
  MUTABLE_FIELDS = {
    "Project" => %w[
      name bpm time_signature_numerator time_signature_denominator
      sample_rate root_note scale_name master_volume_db swing_amount
      workspace_mode theme_name settings_jsonb
    ].freeze,
    "Track" => %w[
      name track_type deck_number position color_hex
      volume_db pan muted soloed armed fx_chain_jsonb input_routing_jsonb
    ].freeze,
    "TrackClip" => %w[
      track_id clip_kind name color_hex start_tick duration_ticks
      source_offset_ticks loop_enabled loop_start_tick loop_end_tick
      gain_db transpose_semitones detune_cents warp_enabled warp_algorithm
      time_stretch_ratio fade_in_ticks fade_out_ticks fade_curve muted
    ].freeze,
    "MidiClip" => %w[
      name length_ticks note_count events_jsonb groove_template_jsonb
    ].freeze,
    "AutomationLane" => %w[
      parameter_path min_value max_value points_jsonb bypassed
    ].freeze
  }.freeze

  JSONB_MERGE_FIELDS = %w[settings_jsonb input_routing_jsonb].freeze

  FIELD_ALIASES = {
    "settings" => "settings_jsonb",
    "fx_chain" => "fx_chain_jsonb",
    "input_routing" => "input_routing_jsonb",
    "points" => "points_jsonb",
    "events" => "events_jsonb"
  }.freeze

  UUID_REGEX = /\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/i
  MAX_TIMELINE_BARS = 100_000.0

  class << self
    def generate_hlc(last_hlc: nil, node_id: "server", now_ms: (Time.current.to_f * 1000).to_i)
      clean_node = sanitize_node_id(node_id)
      wall_ms = now_ms.to_i
      counter = 0

      if last_hlc.present?
        parsed = parse_hlc(last_hlc)
        if parsed && wall_ms <= parsed[:wall_ms]
          wall_ms = parsed[:wall_ms]
          counter = (parsed[:counter] + 1).clamp(0, 0xffff)
        end
      end

      format("%013d-%04x-%s", wall_ms, counter, clean_node)
    end

    def parse_hlc(hlc_string)
      return nil if hlc_string.blank?

      parts = hlc_string.to_s.strip.split("-", 3)
      return nil if parts.size < 2

      {
        wall_ms: parts[0].to_i,
        counter: parts[1].to_i(16),
        node_id: (parts[2].presence || "server").to_s,
        raw: hlc_string.to_s.strip
      }
    end

    def compare_hlc(hlc_a, hlc_b)
      return 0 if hlc_a.blank? && hlc_b.blank?
      return 1 if hlc_b.blank?
      return -1 if hlc_a.blank?

      parsed_a = parse_hlc(hlc_a)
      parsed_b = parse_hlc(hlc_b)
      return hlc_a.to_s <=> hlc_b.to_s if parsed_a.nil? || parsed_b.nil?

      [ parsed_a[:wall_ms], parsed_a[:counter], parsed_a[:node_id] ] <=>
        [ parsed_b[:wall_ms], parsed_b[:counter], parsed_b[:node_id] ]
    end

    def apply_delta!(project, delta_payload)
      payload = delta_payload.to_h.with_indifferent_access
      op_id = payload[:op_id].presence || "op_#{SecureRandom.hex(4)}"
      origin_node_id = sanitize_node_id(payload[:origin_node_id].presence || "server")
      actor = payload[:actor].presence || origin_node_id
      entity_type = normalize_entity_type(payload[:entity_type])
      entity_uuid = payload[:entity_uuid].to_s.strip.presence
      entity_id = payload[:entity_id]
      action = (payload[:action].presence || "update").to_s.downcase
      incoming_hlc = payload[:hlc].presence || generate_hlc(node_id: origin_node_id)
      raw_changes = (payload[:changes] || {}).to_h.stringify_keys
      branch_name = payload[:branch_name].presence

      # Check tombstone protection before applying updates
      if entity_uuid.present? && action != "delete"
        tombstone_hlc = project.state_jsonb&.dig("tombstones", entity_uuid)
        if tombstone_hlc.present? && compare_hlc(incoming_hlc, tombstone_hlc) <= 0
          return build_response(
            ok: true,
            applied: false,
            reason: "tombstoned",
            op_id: op_id,
            origin_node_id: origin_node_id,
            actor: actor,
            entity_type: entity_type,
            entity_uuid: entity_uuid,
            action: action,
            applied_changes: {},
            rejected_fields: raw_changes.keys,
            hlc: incoming_hlc,
            state_jsonb: project.state_jsonb || {},
            serialized_entity: nil,
            project: project
          )
        end
      end

      case action
      when "create"
        apply_create_delta!(
          project: project,
          op_id: op_id,
          origin_node_id: origin_node_id,
          actor: actor,
          entity_type: entity_type,
          entity_uuid: entity_uuid,
          raw_changes: raw_changes,
          incoming_hlc: incoming_hlc,
          branch_name: branch_name
        )
      when "delete"
        apply_delete_delta!(
          project: project,
          op_id: op_id,
          origin_node_id: origin_node_id,
          actor: actor,
          entity_type: entity_type,
          entity_uuid: entity_uuid,
          entity_id: entity_id,
          incoming_hlc: incoming_hlc,
          branch_name: branch_name
        )
      else
        apply_update_delta!(
          project: project,
          op_id: op_id,
          origin_node_id: origin_node_id,
          actor: actor,
          entity_type: entity_type,
          entity_uuid: entity_uuid,
          entity_id: entity_id,
          raw_changes: raw_changes,
          incoming_hlc: incoming_hlc,
          branch_name: branch_name
        )
      end
    end

    def serialize_branch(branch)
      return nil if branch.nil?

      {
        id: branch.id,
        name: branch.name,
        delta_vector: branch.delta_vector,
        committed_at_label: branch.committed_at_label
      }
    end

    def sanitize_clips_payload(raw_clips, fallback_kind: "audio")
      Array(raw_clips).first(256).filter_map do |raw_clip|
        next unless raw_clip.respond_to?(:[])

        clip = coerce_indifferent_hash(raw_clip)
        item_id = clip[:sound_library_item_id].to_i
        item_id = nil if item_id <= 0
        start_bar = clip[:start_bar].to_f.clamp(1.0, MAX_TIMELINE_BARS).round(4)
        length_bars = clip[:length_bars].to_f.clamp(0.0625, MAX_TIMELINE_BARS).round(4)
        max_fade = (length_bars * 0.5).round(4)

        {
          "id" => clip[:id].to_s.strip.slice(0, 64).presence || "clip_#{SecureRandom.hex(4)}",
          "title" => clip[:title].to_s.strip.slice(0, 120).presence || "UNTITLED CLIP",
          "kind" => normalize_clip_kind(clip[:kind], fallback: fallback_kind),
          "start_bar" => start_bar,
          "length_bars" => length_bars,
          "source_offset_bars" => clip[:source_offset_bars].to_f.clamp(0.0, MAX_TIMELINE_BARS).round(4),
          "natural_length_bars" => positive_float_or_nil(clip[:natural_length_bars]),
          "fade_in_bars" => clip[:fade_in_bars].to_f.clamp(0.0, max_fade).round(4),
          "fade_out_bars" => clip[:fade_out_bars].to_f.clamp(0.0, max_fade).round(4),
          "gain_db" => clip[:gain_db].to_f.clamp(-36.0, 12.0).round(2),
          "muted" => ActiveModel::Type::Boolean.new.cast(clip[:muted]) || false,
          "loop_enabled" => ActiveModel::Type::Boolean.new.cast(clip[:loop_enabled]) || false,
          "color" => clip[:color].to_s.strip.slice(0, 32).presence || "cyan",
          "sound_library_item_id" => item_id,
          "url" => item_id ? nil : sanitize_blob_path(clip[:url])
        }
      end
    end

    def sanitize_automation_payload(raw_points)
      Array(raw_points).first(256).filter_map do |raw_pt|
        next unless raw_pt.respond_to?(:[])

        pt = coerce_indifferent_hash(raw_pt)
        {
          "bar" => pt[:bar].to_f.clamp(1.0, MAX_TIMELINE_BARS).round(4),
          "value" => pt[:value].to_f.clamp(0.0, 1.0).round(4)
        }
      end.sort_by { |pt| pt["bar"] }
    end

    def sanitize_markers_payload(raw_markers)
      Array(raw_markers).first(64).filter_map do |raw_marker|
        next unless raw_marker.respond_to?(:[])

        marker = coerce_indifferent_hash(raw_marker)
        color = marker[:color].to_s.strip
        color = "#f59e0b" unless color.match?(/\A#[0-9a-fA-F]{3,8}\z/)

        {
          "id" => marker[:id].to_s.strip.slice(0, 48).presence || "marker_#{SecureRandom.hex(3)}",
          "bar" => marker[:bar].to_f.clamp(1.0, MAX_TIMELINE_BARS).round(4),
          "label" => marker[:label].to_s.strip.slice(0, 40).presence || "Marker",
          "color" => color
        }
      end.sort_by { |m| m["bar"] }
    end

    def coerce_indifferent_hash(obj)
      return obj.to_unsafe_h.with_indifferent_access if obj.respond_to?(:to_unsafe_h)
      return obj.to_h.with_indifferent_access if obj.respond_to?(:to_h)

      {}.with_indifferent_access
    end

    def sanitize_timeline_settings(raw_timeline)
      return {} unless raw_timeline.is_a?(Hash)

      src = raw_timeline.stringify_keys
      out = {}
      out["loop_enabled"] = ActiveModel::Type::Boolean.new.cast(src["loop_enabled"]) if src.key?("loop_enabled")
      out["loop_start_bar"] = src["loop_start_bar"].to_f.clamp(1.0, MAX_TIMELINE_BARS - 1.0).round(4) if src.key?("loop_start_bar")
      if src.key?("loop_end_bar")
        min_end = (out["loop_start_bar"] || 1.0).to_f + 0.25
        out["loop_end_bar"] = src["loop_end_bar"].to_f.clamp(min_end, MAX_TIMELINE_BARS).round(4)
      end
      out["snap_enabled"] = ActiveModel::Type::Boolean.new.cast(src["snap_enabled"]) if src.key?("snap_enabled")
      out["grid_step_bars"] = src["grid_step_bars"].to_f.clamp(0.0625, 4.0).round(4) if src.key?("grid_step_bars")
      out["follow_playhead"] = ActiveModel::Type::Boolean.new.cast(src["follow_playhead"]) if src.key?("follow_playhead")
      out["metronome_enabled"] = ActiveModel::Type::Boolean.new.cast(src["metronome_enabled"]) if src.key?("metronome_enabled")
      out["auto_lanes"] = ActiveModel::Type::Boolean.new.cast(src["auto_lanes"]) if src.key?("auto_lanes")
      out["total_bars"] = src["total_bars"].to_i.clamp(8, MAX_TIMELINE_BARS.to_i) if src.key?("total_bars")
      out["time_signature_numerator"] = src["time_signature_numerator"].to_i.clamp(2, 12) if src.key?("time_signature_numerator")
      if src.key?("time_signature_denominator")
        denom = src["time_signature_denominator"].to_i
        out["time_signature_denominator"] = [ 2, 4, 8, 16 ].include?(denom) ? denom : 4
      end
      out["markers"] = sanitize_markers_payload(src["markers"]) if src.key?("markers")
      out
    end

    def sanitize_blob_path(url)
      str = url.to_s.strip
      return str if str.match?(%r{\A/rails/active_storage/blobs/[^\s"'<>]+\z})

      nil
    end

    def normalize_clip_kind(kind, fallback: "audio")
      val = kind.to_s.downcase
      return val if [ "audio", "midi", "bus" ].include?(val)

      [ "audio", "midi", "bus" ].include?(fallback.to_s) ? fallback.to_s : "audio"
    end

    def positive_float_or_nil(val)
      return nil if val.blank?

      num = val.to_f
      num.positive? ? num.clamp(0.0625, MAX_TIMELINE_BARS).round(4) : nil
    end

    private

      def apply_update_delta!(project:, op_id:, origin_node_id:, actor:, entity_type:, entity_uuid:, entity_id:, raw_changes:, incoming_hlc:, branch_name:)
        record = locate_entity(project, entity_type, entity_uuid, entity_id)
        if record.nil?
          return build_response(
            ok: false,
            applied: false,
            reason: "not_found",
            op_id: op_id,
            origin_node_id: origin_node_id,
            actor: actor,
            entity_type: entity_type,
            entity_uuid: entity_uuid,
            action: "update",
            applied_changes: {},
            rejected_fields: raw_changes.keys,
            hlc: incoming_hlc,
            state_jsonb: {},
            serialized_entity: nil,
            project: project
          )
        end

        allowed_fields = MUTABLE_FIELDS.fetch(entity_type, [])
        applied_changes = {}
        rejected_fields = []

        record.with_lock do
          state = (record.state_jsonb || {}).deep_dup
          hlc_map = (state["hlc"] || {}).stringify_keys

          raw_changes.each do |field_key, value|
            canonical_field = FIELD_ALIASES.fetch(field_key.to_s, field_key.to_s)
            unless allowed_fields.include?(canonical_field)
              rejected_fields << field_key.to_s
              next
            end

            if JSONB_MERGE_FIELDS.include?(canonical_field) && value.is_a?(Hash)
              sanitized_hash = sanitize_jsonb_hash(record, entity_type, canonical_field, value)
              existing_hash = (record.public_send(canonical_field) || {}).deep_dup
              accepted_sub = merge_jsonb_lww!(
                existing_hash,
                sanitized_hash,
                canonical_field,
                hlc_map,
                incoming_hlc,
                rejected_fields
              )
              if accepted_sub.any?
                record.public_send("#{canonical_field}=", existing_hash)
                applied_changes[field_key.to_s] = accepted_sub
              end
              next
            end

            existing_field_hlc = hlc_map[canonical_field]
            if compare_hlc(incoming_hlc, existing_field_hlc) > 0
              coerced_value = coerce_field_value(project, entity_type, canonical_field, value)
              record.public_send("#{canonical_field}=", coerced_value)
              hlc_map[canonical_field] = incoming_hlc
              applied_changes[field_key.to_s] = record.public_send(canonical_field)
            else
              rejected_fields << field_key.to_s
            end
          end

          if applied_changes.any?
            state["hlc"] = hlc_map
            state["tombstone"] = false
            state["last_actor"] = actor
            state["last_hlc"] = incoming_hlc
            record.state_jsonb = state
            record.save!
          end
        end

        advance_project_branch!(project, incoming_hlc, actor, branch_name) if applied_changes.any?

        build_response(
          ok: true,
          applied: applied_changes.any?,
          op_id: op_id,
          origin_node_id: origin_node_id,
          actor: actor,
          entity_type: entity_type,
          entity_uuid: record.uuid,
          entity_id: record.id,
          action: "update",
          applied_changes: applied_changes,
          rejected_fields: rejected_fields,
          hlc: incoming_hlc,
          state_jsonb: record.state_jsonb || {},
          serialized_entity: serialize_entity(record, entity_type),
          project: project
        )
      end

      def apply_create_delta!(project:, op_id:, origin_node_id:, actor:, entity_type:, entity_uuid:, raw_changes:, incoming_hlc:, branch_name:)
        allowed_fields = MUTABLE_FIELDS.fetch(entity_type, [])
        record = nil
        applied_changes = {}
        already_created = false

        project.with_lock do
          record = locate_entity(project, entity_type, entity_uuid, raw_changes["id"])
          if record.present? && record.persisted?
            existing_last = record.state_jsonb&.dig("last_hlc")
            if existing_last.present? && compare_hlc(incoming_hlc, existing_last) <= 0
              already_created = true
            end
          end

          unless already_created
            record ||= build_new_entity(project, entity_type, entity_uuid, raw_changes)

            state = (record.state_jsonb || {}).deep_dup
            hlc_map = (state["hlc"] || {}).stringify_keys

            raw_changes.each do |field_key, value|
              canonical_field = FIELD_ALIASES.fetch(field_key.to_s, field_key.to_s)
              next unless allowed_fields.include?(canonical_field)

              if JSONB_MERGE_FIELDS.include?(canonical_field) && value.is_a?(Hash)
                sanitized_hash = sanitize_jsonb_hash(record, entity_type, canonical_field, value)
                existing_hash = (record.public_send(canonical_field) || {}).deep_dup
                accepted_sub = merge_jsonb_lww!(
                  existing_hash,
                  sanitized_hash,
                  canonical_field,
                  hlc_map,
                  incoming_hlc,
                  []
                )
                record.public_send("#{canonical_field}=", existing_hash)
                applied_changes[field_key.to_s] = accepted_sub if accepted_sub.any?
              else
                coerced_value = coerce_field_value(project, entity_type, canonical_field, value)
                record.public_send("#{canonical_field}=", coerced_value)
                hlc_map[canonical_field] = incoming_hlc
                applied_changes[field_key.to_s] = record.public_send(canonical_field)
              end
            end

            ensure_entity_defaults!(project, record, entity_type, raw_changes)

            state["hlc"] = hlc_map
            state["tombstone"] = false
            state["last_actor"] = actor
            state["last_hlc"] = incoming_hlc
            record.state_jsonb = state
            record.save!
          end
        end

        advance_project_branch!(project, incoming_hlc, actor, branch_name) unless already_created

        build_response(
          ok: true,
          applied: !already_created,
          op_id: op_id,
          origin_node_id: origin_node_id,
          actor: actor,
          entity_type: entity_type,
          entity_uuid: record.uuid,
          entity_id: record.id,
          action: "create",
          applied_changes: applied_changes,
          rejected_fields: [],
          hlc: incoming_hlc,
          state_jsonb: record.state_jsonb || {},
          serialized_entity: serialize_entity(record, entity_type),
          project: project
        )
      end

      def apply_delete_delta!(project:, op_id:, origin_node_id:, actor:, entity_type:, entity_uuid:, entity_id:, incoming_hlc:, branch_name:)
        record = locate_entity(project, entity_type, entity_uuid, entity_id)
        target_uuid = record&.uuid || entity_uuid
        target_id = record&.id || entity_id
        deleted = false

        project.with_lock do
          state = (project.state_jsonb || {}).deep_dup
          tombstones = (state["tombstones"] || {}).stringify_keys
          existing_tombstone = target_uuid.present? ? tombstones[target_uuid] : nil

          if record.nil? && existing_tombstone.present? && compare_hlc(incoming_hlc, existing_tombstone) <= 0
            deleted = false
          else
            if target_uuid.present? && compare_hlc(incoming_hlc, existing_tombstone) > 0
              tombstones[target_uuid] = incoming_hlc
            end

            state["tombstones"] = tombstones
            state["last_actor"] = actor
            state["last_hlc"] = incoming_hlc
            project.state_jsonb = state
            project.save!

            if record.present? && entity_type != "Project"
              record.destroy!
              deleted = true
            elsif target_uuid.present?
              deleted = true
            end
          end
        end

        advance_project_branch!(project, incoming_hlc, actor, branch_name) if deleted

        build_response(
          ok: true,
          applied: deleted,
          op_id: op_id,
          origin_node_id: origin_node_id,
          actor: actor,
          entity_type: entity_type,
          entity_uuid: target_uuid,
          entity_id: target_id,
          action: "delete",
          applied_changes: deleted ? { "tombstone" => true } : {},
          rejected_fields: [],
          hlc: incoming_hlc,
          state_jsonb: project.state_jsonb || {},
          serialized_entity: { id: target_id, uuid: target_uuid, tombstone: true },
          project: project
        )
      end

      def locate_entity(project, entity_type, entity_uuid, entity_id = nil)
        case entity_type
        when "Project"
          project
        when "Track"
          find_scoped_record(project.tracks, entity_uuid, entity_id)
        when "TrackClip"
          find_scoped_record(project.track_clips, entity_uuid, entity_id)
        when "MidiClip"
          find_scoped_record(project.midi_clips, entity_uuid, entity_id)
        when "AutomationLane"
          find_scoped_record(project.automation_lanes, entity_uuid, entity_id)
        end
      end

      def find_scoped_record(scope, entity_uuid, entity_id)
        if entity_uuid.present? && entity_uuid.match?(UUID_REGEX)
          found = scope.find_by(uuid: entity_uuid)
          return found if found
        end
        return scope.find_by(id: entity_id) if entity_id.present?
        return scope.find_by(id: entity_uuid.to_i) if entity_uuid.present? && entity_uuid.match?(/\A\d+\z/)

        nil
      end

      def build_new_entity(project, entity_type, entity_uuid, raw_changes)
        record =
          case entity_type
          when "Track"
            project.tracks.build
          when "TrackClip"
            project.track_clips.build
          when "MidiClip"
            project.midi_clips.build
          when "AutomationLane"
            project.automation_lanes.build
          else
            raise ArgumentError, "Unsupported entity_type for create: #{entity_type}"
          end

        record.uuid = entity_uuid if entity_uuid.present? && entity_uuid.match?(UUID_REGEX)
        record
      end

      def ensure_entity_defaults!(project, record, entity_type, raw_changes)
        case entity_type
        when "Track"
          next_pos = (project.tracks.maximum(:position) || -1) + 1
          record.position = next_pos if raw_changes["position"].blank? && record.new_record?
          record.name = "Track #{next_pos + 1}" if record.name.blank?
          record.track_type = "audio" if record.track_type.blank?
          record.color_hex = "#38bdf8" if record.color_hex.blank?
        when "TrackClip"
          track =
            if raw_changes["track_uuid"].present?
              project.tracks.find_by(uuid: raw_changes["track_uuid"])
            elsif record.track_id.present?
              project.tracks.find_by(id: record.track_id)
            end
          track ||= project.tracks.order(:position).first
          record.track = track if track

          default_kind = track&.track_type.in?(%w[midi instrument]) ? "midi" : "audio"
          record.clip_kind = raw_changes["clip_kind"].presence || record.clip_kind.presence || default_kind

          if raw_changes["midi_clip_id"].present? && record.clip_kind == "midi"
            record.midi_clip = project.midi_clips.find_by(id: raw_changes["midi_clip_id"])
          elsif raw_changes["audio_sample_id"].present? && record.clip_kind == "audio"
            record.audio_sample = project.audio_samples.find_by(id: raw_changes["audio_sample_id"])
          end

          if record.audio_sample_id.nil? && record.midi_clip_id.nil? && track
            sample, midi = StudioBootstrapper.ensure_default_clip_source_for!(track, record.clip_kind)
            record.audio_sample = sample
            record.midi_clip = midi
          end

          record.name = "#{track&.name&.split('•')&.last&.strip || 'Pattern'} Clip" if record.name.blank?
          record.color_hex = track&.color_hex || "#f59e0b" if record.color_hex.blank?
          record.duration_ticks = 3840 if record.duration_ticks.to_i <= 0
          record.loop_end_tick = record.duration_ticks if record.loop_end_tick.to_i <= 0
        end
      end

      def coerce_field_value(project, entity_type, canonical_field, value)
        if entity_type == "TrackClip" && canonical_field == "track_id" && value.is_a?(String) && value.match?(UUID_REGEX)
          target_track = project.tracks.find_by(uuid: value)
          return target_track.id if target_track
        end
        if entity_type == "Track" && canonical_field == "pan"
          pan_val = value.to_f
          return (pan_val.abs > 1.0 ? pan_val / 50.0 : pan_val).clamp(-1.0, 1.0)
        end
        if entity_type == "Project" && canonical_field == "bpm"
          return value.to_f.clamp(30.0, 300.0).round(2)
        end
        value
      end

      def sanitize_jsonb_hash(record, entity_type, canonical_field, raw_hash)
        out = raw_hash.to_h.deep_stringify_keys
        if entity_type == "Track" && canonical_field == "input_routing_jsonb"
          fallback_kind = record.respond_to?(:track_type) ? record.track_type : "audio"
          out["clips"] = sanitize_clips_payload(out["clips"], fallback_kind: fallback_kind) if out.key?("clips")
          out["automation"] = sanitize_automation_payload(out["automation"]) if out.key?("automation")
          out["nr"] = ActiveModel::Type::Boolean.new.cast(out["nr"]) if out.key?("nr")
        elsif entity_type == "Project" && canonical_field == "settings_jsonb"
          if out["timeline"].is_a?(Hash)
            out["timeline"] = sanitize_timeline_settings(out["timeline"])
          end
        end
        out
      end

      def merge_jsonb_lww!(target_hash, incoming_hash, prefix, hlc_map, incoming_hlc, rejected_fields, depth = 0)
        accepted = {}
        incoming_hash.each do |raw_key, val|
          key = raw_key.to_s
          leaf_path = "#{prefix}.#{key}"

          if val.is_a?(Hash) && depth < 4 && val.any?
            target_hash[key] = {} unless target_hash[key].is_a?(Hash)
            sub = merge_jsonb_lww!(target_hash[key], val, leaf_path, hlc_map, incoming_hlc, rejected_fields, depth + 1)
            accepted[key] = sub if sub.any?
          else
            existing_leaf_hlc = hlc_map[leaf_path]
            if compare_hlc(incoming_hlc, existing_leaf_hlc) > 0
              target_hash[key] = val
              hlc_map[leaf_path] = incoming_hlc
              accepted[key] = val
            else
              rejected_fields << leaf_path
            end
          end
        end
        accepted
      end

      def advance_project_branch!(project, incoming_hlc, actor, branch_name = nil)
        branch =
          if branch_name.present?
            CrdtBranch.find_or_create_by!(name: branch_name)
          else
            project.crdt_branch || CrdtBranch.default_branches.first
          end

        return if branch.nil?

        short_hlc = incoming_hlc.to_s.split("-").first(2).join("-")
        encoded_vector = Base64.strict_encode64("hlc:#{short_hlc}:#{actor}")[0, 22]
        branch.update!(
          delta_vector: "AQt/#{encoded_vector}==",
          committed_at_label: "#{Time.current.utc.strftime('%H:%M:%S')} UTC"
        )

        if project.crdt_branch_id != branch.id
          project.update_column(:crdt_branch_id, branch.id)
          project.crdt_branch = branch
        end
      end

      def serialize_entity(record, entity_type)
        case entity_type
        when "Project"
          {
            id: record.id,
            uuid: record.uuid,
            name: record.name,
            bpm: record.bpm.to_f.round(2),
            time_signature_numerator: record.time_signature_numerator,
            time_signature_denominator: record.time_signature_denominator,
            scale_name: record.scale_name,
            master_volume_db: record.master_volume_db.to_f.round(2),
            swing_amount: record.swing_amount.to_f.round(2),
            workspace_mode: record.workspace_mode,
            theme_name: record.theme_name,
            settings: record.settings_jsonb || {},
            state_jsonb: record.state_jsonb || {}
          }
        when "Track"
          StudioBootstrapper.serialize_track(record)
        when "TrackClip"
          StudioBootstrapper.serialize_track_clip(record)
        when "AutomationLane"
          StudioBootstrapper.serialize_automation_lane(record)
        when "MidiClip"
          {
            id: record.id,
            uuid: record.uuid,
            name: record.name,
            length_ticks: record.length_ticks,
            note_count: record.note_count,
            events_jsonb: record.events_jsonb || [],
            state_jsonb: record.state_jsonb || {}
          }
        end
      end

      def build_response(attrs)
        project = attrs.delete(:project)
        applied_changes = attrs[:applied_changes] || {}
        state_jsonb = attrs[:state_jsonb] || {}
        attrs.merge(
          accepted_changes: applied_changes,
          state_hlc: state_jsonb["hlc"] || {},
          branch: serialize_branch(project&.crdt_branch)
        )
      end

      def normalize_entity_type(raw_type)
        case raw_type.to_s.strip.underscore
        when "project", "projects"
          "Project"
        when "track", "tracks"
          "Track"
        when "track_clip", "track_clips", "clip", "trackclip"
          "TrackClip"
        when "midi_clip", "midi_clips", "midiclip"
          "MidiClip"
        when "automation_lane", "automation_lanes", "automationlane"
          "AutomationLane"
        else
          "Project"
        end
      end

      def sanitize_node_id(node_id)
        node_id.to_s.gsub(/[^a-zA-Z0-9_]/, "_")[0, 32].presence || "server"
      end
  end
end
