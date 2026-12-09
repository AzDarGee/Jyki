# frozen_string_literal: true

class CrdtBranch < ApplicationRecord
  belongs_to :project, optional: true, inverse_of: :crdt_branches
  belongs_to :parent_branch, class_name: "CrdtBranch", optional: true
  has_many :child_branches, class_name: "CrdtBranch", foreign_key: :parent_branch_id, dependent: :nullify, inverse_of: :parent_branch
  has_many :projects, dependent: :nullify, inverse_of: :crdt_branch

  validates :name, presence: true, length: { maximum: 120 }
  validates :delta_vector, presence: true

  before_validation :ensure_branch_defaults

  scope :newest_first, -> { order(version_number: :desc, id: :desc) }

  def self.for_project(project)
    return order(id: :desc) if project.nil?

    where(project_id: project.id).newest_first
  end

  def self.default_branches_for(project)
    return default_branches if project.nil?

    existing = where(project_id: project.id).newest_first.to_a
    return existing if existing.any?

    # For the legacy default workstation session, preserve recognizable starter branches with real snapshots
    if project.name == WorkstationController::WORKSTATION_PROJECT_NAME
      base_snapshot = CrdtSyncEngine.capture_project_snapshot(project)
      main_branch = create!(
        project: project,
        name: "main (master-bus-locked)",
        delta_vector: "AQT/AQABc2FhbnNreXJkdW1Rhdw==",
        committed_at_label: "17:00 UTC",
        commit_message: "Master-bus locked baseline",
        author_name: project.user&.username.presence || "saanskara",
        version_number: 1,
        snapshot_jsonb: base_snapshot
      )

      alt_snapshot = base_snapshot.deep_dup
      alt_snapshot["project"]["bpm"] = (alt_snapshot.dig("project", "bpm").to_f + 4.0).clamp(40.0, 240.0).round(2)
      if alt_snapshot["tracks"].is_a?(Array) && alt_snapshot["tracks"].first.is_a?(Hash)
        alt_snapshot["tracks"].first["volume_db"] = 1.5
      end

      alt_branch = create!(
        project: project,
        parent_branch: main_branch,
        name: "alt-808-saturation-pass",
        delta_vector: "AQf/AgB4808tZzxpZGUtcmFtCA==",
        committed_at_label: "17:12 UTC",
        commit_message: "+4 BPM & saturated 808 sub pass",
        author_name: project.user&.username.presence || "saanskara",
        version_number: 2,
        snapshot_jsonb: alt_snapshot
      )

      project.update_column(:crdt_branch_id, main_branch.id) if project.crdt_branch_id.nil?
      return [ alt_branch, main_branch ]
    end

    initial = CrdtSyncEngine.commit_branch!(
      project,
      name: "main",
      commit_message: "Initial project snapshot",
      author: project.user&.username.presence || "producer"
    )
    [ initial ]
  rescue ActiveRecord::RecordInvalid
    where(project_id: project.id).newest_first.to_a
  end

  def self.default_branches
    existing = where(project_id: nil).order(:id).to_a
    return existing if existing.any?

    [
      create!(
        name: "main (master-bus-locked)",
        delta_vector: "AQT/AQABc2FhbnNreXJkdW1Rhdw==",
        committed_at_label: "17:00 UTC"
      ),
      create!(
        name: "alt-808-saturation-pass",
        delta_vector: "AQf/AgB4808tZzxpZGUtcmFtCA==",
        committed_at_label: "17:12 UTC"
      )
    ]
  rescue ActiveRecord::RecordInvalid
    order(:id).to_a
  end

  def has_snapshot?
    snapshot_jsonb.is_a?(Hash) && snapshot_jsonb["project"].is_a?(Hash)
  end

  def snapshot_summary
    return { has_snapshot: false, bpm: nil, track_count: 0, clip_count: 0 } unless has_snapshot?

    tracks = Array(snapshot_jsonb["tracks"])
    clip_count = tracks.sum { |t| Array(t.dig("input_routing_jsonb", "clips")).size }
    bpm_raw = snapshot_jsonb.dig("project", "bpm").to_f.round(2)
    bpm = (bpm_raw == bpm_raw.to_i) ? bpm_raw.to_i : bpm_raw
    {
      has_snapshot: true,
      bpm: bpm,
      track_count: tracks.size,
      clip_count: clip_count
    }
  end

  def active_for?(proj)
    proj.present? && proj.crdt_branch_id == id
  end

  private

    def ensure_branch_defaults
      if delta_vector.blank?
        slug = name.to_s.parameterize.presence || "snapshot"
        encoded = Base64.strict_encode64("yjs:#{slug}:#{Time.current.to_i}")[0, 22]
        self.delta_vector = "AQt/#{encoded}=="
      end
      self.committed_at_label = "#{Time.current.utc.strftime('%H:%M')} UTC" if committed_at_label.blank?
      self.author_name = "producer" if author_name.blank?
      self.version_number = 1 if version_number.to_i <= 0
    end
end
