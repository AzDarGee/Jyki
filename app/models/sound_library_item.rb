# frozen_string_literal: true

class SoundLibraryItem < ApplicationRecord
  KINDS = [ "audio", "midi" ].freeze

  AUDIO_EXTENSIONS = [
    ".wav", ".mp3", ".flac", ".aiff", ".aif",
    ".ogg", ".m4a", ".aac", ".webm", ".opus"
  ].freeze

  MIDI_EXTENSIONS = [ ".mid", ".midi" ].freeze

  SUPPORTED_EXTENSIONS = (AUDIO_EXTENSIONS + MIDI_EXTENSIONS).freeze

  MIDI_CONTENT_TYPES = [
    "audio/midi",
    "audio/x-midi",
    "audio/sp-midi",
    "application/midi",
    "application/x-midi"
  ].freeze

  MAX_FILE_SIZE = 100.megabytes

  belongs_to :user, inverse_of: :sound_library_items
  belongs_to :project, optional: true, inverse_of: :sound_library_items
  has_one_attached :file

  scope :recent_first, -> { with_attached_file.includes(:project).order(created_at: :desc, id: :desc) }

  def self.folder_key_for(project_id)
    project_id.present? ? "project_#{project_id}" : "unassigned"
  end

  def folder_key
    self.class.folder_key_for(project_id)
  end

  before_validation :populate_metadata_from_file

  validates :title, presence: true, length: { maximum: 255 }
  validates :kind, inclusion: { in: KINDS }
  validate :file_must_be_supported_audio_or_midi

  def subtitle_label
    format_label = file_format_label
    size_label = file.attached? ? ActiveSupport::NumberHelper.number_to_human_size(file.blob.byte_size) : nil
    [ format_label, size_label ].compact.join(" · ")
  end

  def file_format_label
    return "MIDI" if kind == "midi"

    ext = file_extension.delete_prefix(".").upcase
    ext.present? ? ext : "AUDIO"
  end

  private

    def populate_metadata_from_file
      return unless file.attached?

      self.title = file.filename.to_s if title.blank?
      self.kind = detect_kind
    end

    def detect_kind
      return "midi" if midi_file?

      "audio"
    end

    def file_extension
      return "" unless file.attached?

      File.extname(file.filename.to_s).downcase
    end

    def file_content_type
      return "" unless file.attached?

      file.blob.content_type.to_s.downcase
    end

    def midi_file?
      MIDI_EXTENSIONS.include?(file_extension) || MIDI_CONTENT_TYPES.include?(file_content_type)
    end

    def audio_file?
      AUDIO_EXTENSIONS.include?(file_extension) || (file_content_type.start_with?("audio/") && !midi_file?)
    end

    def file_must_be_supported_audio_or_midi
      unless file.attached?
        errors.add(:file, "must be attached")
        return
      end

      unless audio_file? || midi_file?
        errors.add(:file, "must be an audio or MIDI file (#{SUPPORTED_EXTENSIONS.join(', ')})")
      end

      if file.blob.byte_size > MAX_FILE_SIZE
        errors.add(:file, "must be smaller than 100 MB")
      end
    end
end
