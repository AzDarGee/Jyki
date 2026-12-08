# frozen_string_literal: true

require "test_helper"

# Chrome 158+ rejects CDP Storage.clearDataForOrigin with origin: "*" in Capybara 3.40's reset!.
module Chrome158CapybaraResetPatch
  def execute_cdp(cmd, params = {})
    super
  rescue Selenium::WebDriver::Error::InvalidArgumentError => e
    raise unless cmd == "Storage.clearDataForOrigin" && params[:origin] == "*"

    super("Network.clearBrowserCookies")
  end
end

Capybara::Selenium::Driver::ChromeDriver.prepend(Chrome158CapybaraResetPatch)

class ApplicationSystemTestCase < ActionDispatch::SystemTestCase
  driven_by :selenium, using: :headless_chrome, screen_size: [ 1440, 900 ] do |driver_options|
    driver_options.add_argument("--enable-unsafe-webgpu")
    driver_options.add_argument("--enable-webgl")
    driver_options.add_argument("--ignore-gpu-blocklist")
  end
end
