# frozen_string_literal: true

require "test_helper"

class SoundLibraryItemTest < ActiveSupport::TestCase
  self.fixture_table_names = []

  setup do
    @user = User.create!(
      username: "sound_tester",
      email: "sound_tester@example.com",
      password: "password123",
      password_confirmation: "password123",
      confirmed_at: Time.current
    )
  end

  test "accepts audio files and derives title and audio kind" do
    item = @user.sound_library_items.new
    item.file.attach(
      io: StringIO.new("RIFF\x00\x00\x00\x00WAVEfmt "),
      filename: "808_sub_bass.wav",
      content_type: "audio/wav"
    )

    assert item.save, item.errors.full_messages.to_sentence
    assert_equal "808_sub_bass.wav", item.title
    assert_equal "audio", item.kind
    assert_match(/\AWAV · /, item.subtitle_label)
  end

  test "accepts midi files with audio/midi or application/octet-stream and sets midi kind" do
    midi_bytes = "MThd\x00\x00\x00\x06\x00\x01\x00\x01\x01\xe0"
    item = @user.sound_library_items.new
    item.file.attach(
      io: StringIO.new(midi_bytes),
      filename: "raga_arp_pattern.mid",
      content_type: "application/octet-stream"
    )

    assert item.save, item.errors.full_messages.to_sentence
    assert_equal "raga_arp_pattern.mid", item.title
    assert_equal "midi", item.kind
    assert_match(/\AMIDI · /, item.subtitle_label)
  end

  test "requires an attached file" do
    item = @user.sound_library_items.new(title: "Empty Sample")

    assert_not item.valid?
    assert_includes item.errors[:file], "must be attached"
  end

  test "rejects unsupported file types" do
    item = @user.sound_library_items.new
    item.file.attach(
      io: StringIO.new("not audio"),
      filename: "notes.txt",
      content_type: "text/plain"
    )

    assert_not item.valid?
    assert_match(/must be an audio or MIDI file/, item.errors[:file].join(", "))
  end

  test "optionally belongs to a project and nullifies project_id when project is destroyed" do
    project = Project.create!(
      user: @user,
      name: "Midnight Raga Beat",
      project_type: "beat",
      bpm: 132.0
    )

    item = @user.sound_library_items.new(project: project)
    item.file.attach(
      io: StringIO.new("RIFF\x00\x00\x00\x00WAVEfmt "),
      filename: "tabla_loop.wav",
      content_type: "audio/wav"
    )

    assert item.save, item.errors.full_messages.to_sentence
    assert_equal project, item.project
    assert_includes project.sound_library_items, item

    project.destroy!
    item.reload
    assert_nil item.project_id
  end
end
